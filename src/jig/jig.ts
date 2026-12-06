/*
 * Copyright 2026 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

/**
 * Photon smoke-test jig: a headless multi-client page driven by the playwright
 * control process in aurora-testing (photon/smoke/smoke.spec.ts).
 *
 * One jig page per homeserver, one SDK Client per test user on that server
 * (each with its own IndexedDB store). The jig is a PURE EXECUTOR: the
 * control process holds the seeded RNG and the model; the jig performs
 * commands and reports observations.
 *
 *   /jig.html?hs=http://localhost:18001&server=synapse1&users=alice1,bob1
 *
 * RPC surface (called via page.evaluate):
 *   window.jig.ready()                     per-user boot state
 *   window.jig.exec(user, cmd)             perform one operation
 *   window.jig.snapshot(user, roomId?)     membership/PL/name/UTD observation
 *   window.jig.snapshotAll(roomId?)        the same for every ready user
 *   window.jig.storeStats(user)            IndexedDB bytes
 *   window.jig.exportRoom(user, roomId)    photon DAG + state JSON (debugging)
 */

import {
    EventOrTransactionId,
    initPlatform,
    LogLevel,
    Membership,
    MessageType,
    MsgLikeKind,
    TimelineDiff_Tags,
    TimelineItemContent,
    uniffiInitAsync,
    type ClientInterface,
    type ClientSessionDelegate,
    type RoomInterface,
    type Session,
    type SyncServiceInterface,
    type TaskHandleInterface,
    type TimelineDiff,
    type TimelineInterface,
    type TimelineItemInterface,
} from "../index.web";
import { SessionStore } from "../SessionStore";
import {
    createAuthenticationClient,
    restoreClient,
    validateNativeSlidingSync,
} from "../utils/clientBuilder";

const params = new URLSearchParams(window.location.search);
const HS = params.get("hs") ?? "http://localhost:18001";

/**
 * Each client gets its own origin (`<user>.localhost` resolves to loopback),
 * since browsers allow only 6 HTTP/1.1 connections per host:port and every
 * client parks sliding-sync long-polls on them: sharing one origin starves
 * key queries and to-device sends until a poll returns (30s).
 */
function hsFor(user: string): string {
    const url = new URL(HS);
    if (url.hostname === "localhost") url.hostname = `${user}.localhost`;
    return url.toString().replace(/\/$/, "");
}
const SERVER = params.get("server") ?? "synapse1";
const USERS = (params.get("users") ?? "").split(",").filter(Boolean);
const PASSWORD = params.get("password") ?? "secret";
/** Anti-entropy period: how often each client tells room members its heads. */
// Hadron with one MLS leaf per user (virtual clients): recovery is set up
// before the first room, since a leaf needs a succession key.
const SHARED = params.get("shared") === "1";
const RESYNC_MS = Number(params.get("resync") ?? 60) * 1000;

const statusEl = document.getElementById("status")!;

function errStr(e: unknown): string {
    if (e instanceof Error) return `${e.name}: ${e.message}`;
    return String(e);
}

type ExecResult = { ok: boolean; error?: string; roomId?: string };

type Cmd =
    | { kind: "leaveAll" }
    | { kind: "createRoom"; name: string; vanillaMls?: boolean }
    | { kind: "acceptInvite"; roomId: string }
    | { kind: "invite"; roomId: string; target: string }
    | { kind: "kick"; roomId: string; target: string }
    | { kind: "ban"; roomId: string; target: string }
    | { kind: "unban"; roomId: string; target: string }
    | { kind: "setName"; roomId: string; name: string }
    | { kind: "rotate"; roomId: string }
    | { kind: "setPower"; roomId: string; target: string; level: number }
    | { kind: "sendMessage"; roomId: string; text: string };

interface Utd {
    eventId: string | undefined;
    sender: string;
}

interface Snapshot {
    user: string;
    membership: string | undefined;
    roomId: string | undefined;
    roomName: string | undefined;
    joinedMembers: string[];
    powerLevels: Record<string, number>;
    msgCount: number;
    msgBodies: string[];
    utds: Utd[];
    lastError: string | undefined;
}

class JigUser {
    public state = "booting";
    public lastError: string | undefined;
    private client!: ClientInterface;
    private syncService!: SyncServiceInterface;
    private timeline: TimelineInterface | undefined;
    private timelineRoomId: string | undefined;
    private listenerHandle: TaskHandleInterface | undefined;
    private items: TimelineItemInterface[] = [];

    constructor(
        public readonly user: string,
        public readonly mxid: string,
    ) {}

    private sessionDelegate(store: SessionStore): ClientSessionDelegate {
        return {
            retrieveSessionFromKeychain: (userId: string): Session => {
                const data = store.loadSessionsSync()?.[userId];
                if (!data) throw new Error(`no session for ${userId}`);
                return data.session;
            },
            saveSessionInKeychain: (session: Session): void => {
                store.save(session);
            },
        };
    }

    async boot(): Promise<void> {
        const store = new SessionStore();
        const existing = (await store.load())?.[this.mxid];
        if (existing) {
            this.client = await restoreClient(
                existing.session,
                existing.passphrase,
                existing.storeId,
                this.sessionDelegate(store),
            );
        } else {
            const { client, passphrase, storeId } =
                await createAuthenticationClient(
                    hsFor(this.user),
                    this.sessionDelegate(store),
                    // Discovery would hand back public_baseurl (one origin).
                    true,
                );
            await client.login(this.user, PASSWORD, "jig", undefined);
            validateNativeSlidingSync(client);
            store.save(client.session(), passphrase, storeId);
            this.client = client;
        }

        // Login bootstraps cross-signing (autoEnableCrossSigning); wait for it
        // so photonEnable doesn't race it into a second identity.
        await this.client.encryption().waitForE2eeInitializationTasks();
        if (SHARED) this.client.photonShareLeaf();
        await this.client.photonEnable(true);
        if (SHARED && !existing) {
            await this.client
                .encryption()
                .enableRecovery(false, undefined, { onUpdate: () => {} });
        }

        this.syncService = await this.client
            .syncService()
            .withOfflineMode()
            .finish();
        // Drives sliding-sync room subscriptions; must exist before start.
        this.syncService.roomListService();
        await this.syncService.start();

        const resync = () =>
            this.client
                .photonResync()
                .catch((e) => console.warn(`photon resync failed: ${errStr(e)}`));
        void resync();
        setInterval(resync, RESYNC_MS);
        this.state = "ready";
    }

    private room(roomId: string): RoomInterface {
        const room = this.client.getRoom(roomId);
        if (!room) throw new Error(`room ${roomId} not found`);
        return room;
    }

    /** The smoke room as this client currently sees it (joined or invited). */
    private currentRoom(roomId?: string): RoomInterface | undefined {
        if (roomId) return this.client.getRoom(roomId) ?? undefined;
        return this.client
            .rooms()
            .find(
                (r) =>
                    r.membership() === Membership.Joined ||
                    r.membership() === Membership.Invited,
            );
    }

    /** Mirror the SDK's positional timeline diff stream into `items`. */
    private applyDiffs(diffs: TimelineDiff[]): void {
        for (const update of diffs) {
            switch (update.tag) {
                case TimelineDiff_Tags.Set:
                    this.items[update.inner.index] = update.inner.value;
                    break;
                case TimelineDiff_Tags.PushBack:
                    this.items.push(update.inner.value);
                    break;
                case TimelineDiff_Tags.PushFront:
                    this.items.unshift(update.inner.value);
                    break;
                case TimelineDiff_Tags.Clear:
                    this.items = [];
                    break;
                case TimelineDiff_Tags.PopFront:
                    this.items.shift();
                    break;
                case TimelineDiff_Tags.PopBack:
                    this.items.pop();
                    break;
                case TimelineDiff_Tags.Insert:
                    this.items.splice(update.inner.index, 0, update.inner.value);
                    break;
                case TimelineDiff_Tags.Remove:
                    this.items.splice(update.inner.index, 1);
                    break;
                case TimelineDiff_Tags.Truncate:
                    this.items = this.items.slice(0, update.inner.length);
                    break;
                case TimelineDiff_Tags.Reset:
                    this.items = [...update.inner.values];
                    break;
                case TimelineDiff_Tags.Append:
                    this.items.push(...update.inner.values);
                    break;
            }
        }
    }

    /** Attach (or re-attach) the timeline mirror to the given room. */
    private async attachTimeline(roomId: string, force = false): Promise<void> {
        if (!force && this.timelineRoomId === roomId && this.timeline) return;
        this.listenerHandle?.cancel();
        this.items = [];
        this.timeline = await this.room(roomId).timeline();
        this.timelineRoomId = roomId;
        this.listenerHandle = await this.timeline.addListener({
            onUpdate: (diff: TimelineDiff[]) => this.applyDiffs(diff),
        });
    }

    async exec(cmd: Cmd): Promise<ExecResult> {
        try {
            switch (cmd.kind) {
                case "leaveAll": {
                    for (const room of this.client.rooms()) {
                        const m = room.membership();
                        if (m === Membership.Joined || m === Membership.Invited) {
                            await room.leave();
                        }
                    }
                    this.listenerHandle?.cancel();
                    this.listenerHandle = undefined;
                    this.timeline = undefined;
                    this.timelineRoomId = undefined;
                    this.items = [];
                    return { ok: true };
                }
                case "createRoom": {
                    const roomId = cmd.vanillaMls
                        ? await this.client.photonCreateRoomWith(cmd.name, true)
                        : await this.client.photonCreateRoom(cmd.name);
                    await this.attachTimeline(roomId);
                    return { ok: true, roomId };
                }
                case "acceptInvite": {
                    const room = this.room(cmd.roomId);
                    if (room.membership() !== Membership.Invited) {
                        return {
                            ok: false,
                            error: `not invited (membership=${Membership[room.membership()]})`,
                        };
                    }
                    await room.join();
                    await this.attachTimeline(cmd.roomId, true);
                    return { ok: true };
                }
                case "invite":
                    await this.room(cmd.roomId).inviteUserById(cmd.target);
                    return { ok: true };
                case "kick":
                    await this.room(cmd.roomId).kickUser(cmd.target, undefined);
                    return { ok: true };
                case "ban":
                    await this.room(cmd.roomId).banUser(cmd.target, undefined);
                    return { ok: true };
                case "unban":
                    await this.room(cmd.roomId).unbanUser(cmd.target, undefined);
                    return { ok: true };
                case "setName":
                    await this.room(cmd.roomId).setName(cmd.name);
                    return { ok: true };
                case "rotate":
                    await this.client.photonRotateLeaf(cmd.roomId);
                    return { ok: true };
                case "setPower":
                    await this.room(cmd.roomId).updatePowerLevelsForUsers([
                        { userId: cmd.target, powerLevel: BigInt(cmd.level) },
                    ]);
                    return { ok: true };
                case "sendMessage": {
                    await this.attachTimeline(cmd.roomId);
                    const content = this.timeline!.createMessageContent(
                        MessageType.Text.new({
                            content: { body: cmd.text, formatted: undefined },
                        }),
                    );
                    if (!content) throw new Error("createMessageContent failed");
                    await this.timeline!.send(content);
                    return { ok: true };
                }
            }
        } catch (e) {
            this.lastError = errStr(e);
            return { ok: false, error: this.lastError };
        }
    }

    async snapshot(roomId?: string): Promise<Snapshot> {
        const base: Snapshot = {
            user: this.user,
            membership: undefined,
            roomId: undefined,
            roomName: undefined,
            joinedMembers: [],
            powerLevels: {},
            msgCount: 0,
            msgBodies: [],
            utds: [],
            lastError: this.lastError,
        };
        const room = this.currentRoom(roomId);
        if (!room) return base;
        base.roomId = room.id();
        base.membership = Membership[room.membership()];
        base.roomName = room.rawName();

        if (room.membership() === Membership.Joined) {
            try {
                const iter = await room.members();
                for (;;) {
                    const chunk = iter.nextChunk(50);
                    if (!chunk || chunk.length === 0) break;
                    for (const m of chunk) {
                        // MembershipState is a tagged union; Join is a tag.
                        if ((m.membership as { tag?: string }).tag === "Join") {
                            base.joinedMembers.push(m.userId);
                        }
                    }
                }
                base.joinedMembers.sort();
            } catch (e) {
                base.lastError = `members: ${errStr(e)}`;
            }
            try {
                const pls = await room.getPowerLevels();
                for (const [uid, lvl] of pls.userPowerLevels()) {
                    base.powerLevels[uid] = Number(lvl);
                }
            } catch (e) {
                base.lastError = `powerLevels: ${errStr(e)}`;
            }
            // A client that was kicked + re-invited gets a fresh Room object.
            try {
                await this.attachTimeline(room.id());
            } catch (e) {
                base.lastError = `timeline: ${errStr(e)}`;
            }
        }

        for (const item of this.items) {
            const ev = item.asEvent();
            if (!ev) continue;
            const c = ev.content;
            if (!TimelineItemContent.MsgLike.instanceOf(c)) continue;
            const msg = c.inner.content;
            if (MsgLikeKind.UnableToDecrypt.instanceOf(msg.kind)) {
                const eot = ev.eventOrTransactionId;
                base.utds.push({
                    eventId: EventOrTransactionId.EventId.instanceOf(eot)
                        ? eot.inner.eventId
                        : undefined,
                    sender: ev.sender,
                });
            } else if (MsgLikeKind.Message.instanceOf(msg.kind)) {
                base.msgCount++;
                const msgType = msg.kind.inner.content.msgType;
                if (MessageType.Text.instanceOf(msgType)) {
                    base.msgBodies.push(msgType.inner.content.body);
                }
            }
        }
        return base;
    }

    /** Raw IndexedDB scan: values are encrypted blobs, but their sizes are real. */
    exportRoom(roomId: string): Promise<string> {
        return this.client.photonExportRoom(roomId);
    }

    async storeStats(): Promise<{
        storeName: string | undefined;
        idbTotalBytes: number;
        idbPerStore: Record<string, { records: number; bytes: number }>;
    }> {
        const store = new SessionStore();
        const storeId = store.loadSessionsSync()?.[this.mxid]?.storeId;
        const storeName = storeId ? store.getStoreName(storeId) : undefined;
        const perStore: Record<string, { records: number; bytes: number }> = {};
        let total = 0;
        if (storeName) {
            for (const dbInfo of await indexedDB.databases()) {
                if (!dbInfo.name?.startsWith(storeName)) continue;
                const db = await new Promise<IDBDatabase>((resolve, reject) => {
                    const req = indexedDB.open(dbInfo.name!);
                    req.onsuccess = () => resolve(req.result);
                    req.onerror = () => reject(req.error);
                });
                try {
                    for (const osName of Array.from(db.objectStoreNames)) {
                        const stats = await new Promise<{
                            records: number;
                            bytes: number;
                        }>((resolve, reject) => {
                            const cursorReq = db
                                .transaction(osName, "readonly")
                                .objectStore(osName)
                                .openCursor();
                            let records = 0;
                            let bytes = 0;
                            cursorReq.onsuccess = () => {
                                const cursor = cursorReq.result;
                                if (!cursor) return resolve({ records, bytes });
                                records++;
                                bytes += approxSize(cursor.value);
                                cursor.continue();
                            };
                            cursorReq.onerror = () => reject(cursorReq.error);
                        });
                        perStore[`${dbInfo.name}/${osName}`] = stats;
                        total += stats.bytes;
                    }
                } finally {
                    db.close();
                }
            }
        }
        return { storeName, idbTotalBytes: total, idbPerStore: perStore };
    }
}

function approxSize(value: unknown): number {
    if (value == null) return 0;
    if (value instanceof ArrayBuffer) return value.byteLength;
    if (ArrayBuffer.isView(value)) return value.byteLength;
    if (typeof value === "string") return value.length;
    // Encrypted store values are byte arrays as plain number arrays, millions
    // long; walking them entry by entry takes minutes.
    if (Array.isArray(value) && typeof value[0] === "number") return value.length;
    if (typeof value === "object") {
        let n = 0;
        for (const [k, v] of Object.entries(value)) n += k.length + approxSize(v);
        return n;
    }
    return 8;
}

await uniffiInitAsync();
try {
    initPlatform(
        {
            logLevel: LogLevel.Info,
            traceLogPacks: [],
            extraTargets: ["matrix_sdk::photon"],
            writeToStdoutOrSystem: true,
            writeToFiles: undefined,
        },
        true,
    );
} catch (e) {
    console.warn("initPlatform failed (already initialised?):", e);
}

const jigUsers = new Map<string, JigUser>();
for (const user of USERS) {
    jigUsers.set(user, new JigUser(user, `@${user}:${SERVER}`));
}

function renderStatus(): void {
    const lines = [`jig ${SERVER} (${HS}): ${USERS.length} users`];
    for (const ju of jigUsers.values()) {
        lines.push(`  ${ju.user}: ${ju.state}${ju.lastError ? ` (${ju.lastError})` : ""}`);
    }
    statusEl.textContent = lines.join("\n");
}

const BOOT_CONCURRENCY = 4;
const bootQueue = [...jigUsers.values()];
async function bootWorker(): Promise<void> {
    for (;;) {
        const ju = bootQueue.shift();
        if (!ju) return;
        const t0 = performance.now();
        try {
            await ju.boot();
            console.log(
                `JIG ${JSON.stringify({ user: ju.user, cmd: "boot", ok: true, ms: Math.round(performance.now() - t0) })}`,
            );
        } catch (e) {
            ju.state = `error: ${errStr(e)}`;
            console.error(`jig boot failed for ${ju.user}:`, e);
            console.log(
                `JIG ${JSON.stringify({ user: ju.user, cmd: "boot", ok: false, error: errStr(e) })}`,
            );
        }
        renderStatus();
    }
}

function getUser(user: string): JigUser {
    const ju = jigUsers.get(user);
    if (!ju) throw new Error(`unknown jig user ${user}`);
    return ju;
}

declare global {
    interface Window {
        jig: {
            server: string;
            ready: () => Record<string, string>;
            exec: (user: string, cmd: Cmd) => Promise<ExecResult>;
            snapshot: (user: string, roomId?: string) => Promise<Snapshot>;
            snapshotAll: (roomId?: string) => Promise<Record<string, Snapshot>>;
            storeStats: (user: string) => Promise<unknown>;
            exportRoom: (user: string, roomId: string) => Promise<string>;
        };
    }
}

window.jig = {
    server: SERVER,
    ready: () => {
        const out: Record<string, string> = {};
        for (const ju of jigUsers.values()) out[ju.user] = ju.state;
        return out;
    },
    exec: async (user: string, cmd: Cmd): Promise<ExecResult> => {
        const t0 = performance.now();
        const res = await getUser(user).exec(cmd);
        console.log(
            `JIG ${JSON.stringify({ user, cmd: cmd.kind, target: (cmd as { target?: string }).target, ok: res.ok, error: res.error, ms: Math.round(performance.now() - t0) })}`,
        );
        renderStatus();
        return res;
    },
    snapshot: (user: string, roomId?: string) => getUser(user).snapshot(roomId),
    snapshotAll: async (roomId?: string) => {
        const out: Record<string, Snapshot> = {};
        await Promise.all(
            [...jigUsers.values()].map(async (ju) => {
                if (ju.state !== "ready") return;
                out[ju.user] = await ju.snapshot(roomId);
            }),
        );
        return out;
    },
    storeStats: (user: string) => getUser(user).storeStats(),
    exportRoom: (user: string, roomId: string) =>
        getUser(user).exportRoom(roomId),
};

renderStatus();
await Promise.all(Array.from({ length: BOOT_CONCURRENCY }, () => bootWorker()));
renderStatus();
console.log(`JIG ${JSON.stringify({ server: SERVER, cmd: "all-booted" })}`);

/*
 * Copyright 2026 New Vector Ltd.
 *
 * SPDX-License-Identifier: AGPL-3.0-only OR GPL-3.0-only OR LicenseRef-Element-Commercial
 * Please see LICENSE files in the repository root for full details.
 */

/**
 * Cyclotron client pane: one SDK client, logged in as one user, showing one
 * room with aurora's room view plus invite/kick buttons, and reporting its
 * state (members, DAG export, MLS export) to the embedding playground via
 * postMessage.
 *
 *   /cyclotron.html?hs=http://localhost:8081&user=alice&server=synapse1&peers=@bob:synapse2,@charlie:synapse3
 *
 * The same page serves the photon, boson, hadron and lepton builds (`arch=`).
 */

import React, { useEffect, useRef, useState } from "react";
import ReactDOM from "react-dom/client";
import {
    initPlatform,
    LogLevel,
    Membership,
    RecoveryState,
    RoomListLoadingState,
    SecretStorageKey,
    SyncServiceState,
    VerificationState,
    uniffiInitAsync,
    type ClientInterface,
    type ClientSessionDelegate,
    type RoomInterface,
    type Session,
} from "../index.web";
import { I18nContext, useViewModel } from "@element-hq/web-shared-components";
import { TooltipProvider } from "@vector-im/compound-web";
import { createI18nApi } from "../utils/i18nApi";
import MemberListView from "../MemberList/MemberListView";
import { RoomViewModel } from "../Room/RoomViewModel";
import { Composer } from "../Timeline/Composer";
import { Timeline } from "../Timeline/Timeline";
import { SessionStore } from "../SessionStore";
import {
    createAuthenticationClient,
    restoreClient,
    validateNativeSlidingSync,
} from "../utils/clientBuilder";
import "../styles.css";
import "../App.css";

const params = new URLSearchParams(window.location.search);
const HS = params.get("hs") ?? "http://localhost:8081";
const USER = params.get("user") ?? "alice";
const SERVER = params.get("server") ?? "synapse1";
const PEERS = (params.get("peers") ?? "").split(",").filter(Boolean);
const MXID = `@${USER}:${SERVER}`;
/** Which pane this is: a user may have two (two devices). */
const PANE = params.get("pane") ?? USER;
/** Whether this pane is logged out: it was told to log out, or it starts
 * that way (a second device) and has not been told to log in. */
const OUT_KEY = "cyclotron-out";
/** When this pane last logged in, to tell a session made after a wipe began
 * from one the wipe killed. */
const LOGIN_AT_KEY = "cyclotron-login-at";
const loggedOut = () => (localStorage.getItem(OUT_KEY) ?? (params.get("start") === "out" ? "1" : "0")) === "1";

type Arch = "photon" | "boson" | "hadron" | "lepton";
/** The worlds whose rooms are carried by an MLS group. */
const hasMls = (arch: Arch) => arch === "boson" || arch === "hadron";
/** Which world this bundle was built for; the playground passes it. */
const ARCH = (params.get("arch") ?? "photon") as Arch;

/** An error's text: a uniffi error carries its message in `inner.msg`. */
const errStr = (e: unknown): string => {
    const o = e as { message?: string; inner?: { msg?: string } };
    const msg = o?.inner?.msg ?? o?.message;
    return msg ? msg.replace(/^unknown error: /, "") : String(e);
};

/** Drop every stored session and store: the fleet was wiped under us. The
 * stores are deleted on the next boot, when nothing holds them open (a
 * delete now would block on the running client). A pane in
 * another tab holds them open too: it follows via the storage event. */
function forgetAll(out?: boolean): void {
    localStorage.clear();
    localStorage.setItem("cyclotron-forget", "1");
    if (out !== undefined) localStorage.setItem(OUT_KEY, out ? "1" : "0");
    location.reload();
}
async function forgetPending(): Promise<void> {
    if (!localStorage.getItem("cyclotron-forget")) return;
    for (const db of await indexedDB.databases()) {
        if (db.name) await new Promise<void>((resolve) => { const r = indexedDB.deleteDatabase(db.name!); r.onsuccess = r.onerror = r.onblocked = () => resolve(); });
    }
    localStorage.removeItem("cyclotron-forget");
}

/** The fleet was wiped under a running pane: the sync service errors once
 * the server rejects our token. Confirm that is why and start over. */
async function tokenCheck(client: ClientInterface): Promise<void> {
    const r = await fetch(`${HS}/_matrix/client/v3/account/whoami`, { headers: { Authorization: `Bearer ${client.session().accessToken}` } }).catch(() => undefined);
    if (r?.status === 401) { console.warn(`session for ${MXID} rejected, forgetting it`); forgetAll(); }
}

function report(r: Record<string, unknown>) {
    window.parent?.postMessage({ type: "cyclotron", user: USER, pane: PANE, server: SERVER, ...r }, "*");
}

async function boot(setStatusRaw: (s: string) => void): Promise<{ client: ClientInterface; arch: Arch }> {
    const setStatus = (st: string) => { console.log(`boot ${MXID}: ${st}`); setStatusRaw(st); };
    await forgetPending();
    const store = new SessionStore();
    const delegate: ClientSessionDelegate = {
        retrieveSessionFromKeychain: (userId: string): Session => {
            const data = store.loadSessionsSync()?.[userId];
            if (!data) throw new Error(`no session for ${userId}`);
            return data.session;
        },
        saveSessionInKeychain: (session: Session): void => store.save(session),
    };
    let client: ClientInterface | undefined;
    const existing = (await store.load())?.[MXID];
    if (existing) {
        setStatus("restoring session");
        try {
            client = await restoreClient(existing.session, existing.passphrase, existing.storeId, delegate);
            await client.encryption().waitForE2eeInitializationTasks();
        } catch (e) {
            console.warn(`session for ${MXID} is dead, forgetting it: ${errStr(e)}`);
            client = undefined;
        }
    }
    if (!client) {
        setStatus("logging in");
        const built = await createAuthenticationClient(HS, delegate, true);
        await built.client.login(USER, "secret", "cyclotron", undefined);
        validateNativeSlidingSync(built.client);
        store.save(built.client.session(), built.passphrase, built.storeId);
        localStorage.setItem(LOGIN_AT_KEY, String(Date.now()));
        client = built.client;
    }
    setStatus("cross-signing");
    await client.encryption().waitForE2eeInitializationTasks();
    const anyClient = client as unknown as Record<string, unknown>;
    const arch = ARCH;
    if (arch === "lepton") (anyClient.leptonEnable as (b: boolean) => void)(true);
    else await (anyClient.photonEnable as (b: boolean) => Promise<void>)(true);
    setStatus("syncing");
    const sync = await client.syncService().withOfflineMode().finish();
    const roomList = await sync.roomListService().allRooms();
    await sync.start();
    // Kept on the client: an FFI object nothing references is collected,
    // which cancels the forwarding task and drops the service.
    anyClient.syncService = sync;
    anyClient.syncStateHandle = sync.state({ onUpdate: (s) => { if (s === SyncServiceState.Error) void tokenCheck(client!); } });
    // Ready means the first sync has landed: before that the rooms we are
    // already in are unknown and a reset would leave nothing.
    await new Promise<void>((resolve) => {
        const { state, stateStream } = roomList.loadingState({
            onUpdate: (s) => { if (RoomListLoadingState.Loaded.instanceOf(s)) { resolve(); stateStream.cancel(); } },
        });
        if (RoomListLoadingState.Loaded.instanceOf(state)) { resolve(); stateStream.cancel(); }
    });
    if (arch !== "lepton") {
        await crossSign(client).catch((e) => { console.warn("cross-signing:", errStr(e)); window.dispatchEvent(new CustomEvent("rust-error", { detail: `recovery not set up: ${errStr(e)}` })); });
        const resync = () => (anyClient.photonResync as () => Promise<void>)().catch((e) => console.warn(errStr(e)));
        void resync();
        setInterval(resync, 60_000);
    }
    return { client, arch };
}

/**
 * Cross-sign this device, since photon only talks to cross-signed devices:
 * an account's first login enables recovery under a fixed passphrase; later
 * logins (another browser, a wiped profile) recover from it, which signs the
 * new device. Needs the first sync, which brings the secret storage account
 * data.
 */
async function crossSign(client: ClientInterface): Promise<void> {
    const enc = client.encryption();
    // A few goes: the state may not be known yet on a busy machine, and a
    // failure here leaves a user who can make no room (no succession key).
    for (let go = 0; ; go++) {
        try {
            for (let i = 0; i < 80 && enc.recoveryState() === RecoveryState.Unknown; i++) await new Promise((r) => setTimeout(r, 250));
            const state = enc.recoveryState();
            if (state === RecoveryState.Unknown) throw new Error("recovery state unknown");
            if (state === RecoveryState.Disabled) {
                await enc.enableRecovery(false, SecretStorageKey.newFromPassphrase("cyclotron"), { onUpdate: () => {} });
                console.info("recovery enabled");
            } else if (enc.verificationState() !== VerificationState.Verified) {
                await enc.recover("cyclotron");
                console.info("recovered: device cross-signed");
            }
            return;
        } catch (e) {
            if (go >= 4) throw e;
            console.warn("cross-signing, trying again:", errStr(e));
            await new Promise((r) => setTimeout(r, 3000));
        }
    }
}

/**
 * The room this pane shows: the one the playground points at (the room the
 * creator's pane shows), else the first we are joined to or invited to.
 */
function currentRoom(client: ClientInterface, focus?: string, devices?: string): RoomInterface | undefined {
    // Hadron: the user's device group is a room too, but never the room shown.
    const live = (r?: RoomInterface | null) =>
        r && r.id() !== devices && (r.membership() === Membership.Joined || r.membership() === Membership.Invited) ? r : undefined;
    // With a focus room we are not in (yet), show nothing rather than an
    // older room: an invite is probably on its way.
    return focus ? live(client.getRoom(focus)) : client.rooms().find((r) => live(r));
}

async function exportRoom(client: ClientInterface, arch: Arch, roomId: string) {
    const c = client as unknown as Record<string, (id: string) => Promise<string>>;
    const dagJson = arch === "lepton" ? await c.leptonExportRoom?.(roomId) : await c.photonExportRoom?.(roomId);
    const mlsJson = hasMls(arch) ? await c.photonExportMls?.(roomId) : undefined;
    const dag = dagJson ? JSON.parse(dagJson) : undefined;
    // Photon wires carry no event id; the export lists them beside.
    if (dag?.event_ids) dag.events = dag.events.map((e: object, i: number) => ({ event_id: dag.event_ids[i], ...e }));
    return { dag, mls: mlsJson ? JSON.parse(mlsJson) : undefined };
}

/**
 * The room's members as the client's own DAG resolves them (the playground's
 * truth), from the export; the SDK's member list is the fallback.
 */
function membersFromDag(dag: { events: { event_id: string; type: string; state_key?: string; content?: { membership?: string } }[]; state: [string, string, string][] } | undefined) {
    if (!dag) return undefined;
    const byId = new Map(dag.events.map((e) => [e.event_id, e]));
    const tag = { join: "Join", invite: "Invite", leave: "Leave", ban: "Ban", knock: "Knock" } as Record<string, string>;
    const out: { userId: string; membership: string }[] = [];
    for (const [type, key, id] of dag.state) {
        if (type !== "m.room.member") continue;
        const m = byId.get(id)?.content?.membership;
        if (m) out.push({ userId: key, membership: tag[m] ?? m });
    }
    return out.sort((a, b) => a.userId.localeCompare(b.userId));
}

async function members(room: RoomInterface) {
    const out: { userId: string; membership: string }[] = [];
    const iter = await room.members();
    for (;;) {
        const chunk = iter.nextChunk(50);
        if (!chunk || chunk.length === 0) break;
        for (const m of chunk) out.push({ userId: m.userId, membership: (m.membership as { tag?: string }).tag ?? "?" });
    }
    return out.sort((a, b) => a.userId.localeCompare(b.userId));
}

/** Aurora's room view without its header: the pane's bar already names the room. */
function Room({ vm, client }: { vm: RoomViewModel; client: ClientInterface }) {
    const { timelineViewModel, memberListViewModel, invited } = useViewModel(vm);
    return (
        <>
            <main className="mx_MainPanel">
                <Timeline timelineViewModel={timelineViewModel} client={client} />
                {invited ? (
                    <div className="mx_InviteBanner">
                        Invited. <button type="button" onClick={() => void vm.join()}>Accept invite</button>
                    </div>
                ) : (
                    <Composer timelineViewModel={timelineViewModel} />
                )}
            </main>
            <MemberListView vm={memberListViewModel} client={client} />
        </>
    );
}

function Pane() {
    const [status, setStatus] = useState("booting");
    const [client, setClient] = useState<ClientInterface>();
    const [arch, setArch] = useState<Arch>("photon");
    const [room, setRoom] = useState<RoomInterface>();
    // Compared as primitives: a Room handle's membership() can go stale, and
    // replacing the view model every tick would tear the pane down.
    const [roomKey, setRoomKey] = useState<string>();
    const [vm, setVm] = useState<RoomViewModel>();
    const [memberList, setMemberList] = useState<{ userId: string; membership: string }[]>([]);
    const [error, setError] = useState<string>();
    const [focus, setFocus] = useState<string>();
    const [kind, setKind] = useState<string>();
    const clientRef = useRef<ClientInterface | undefined>(undefined);
    clientRef.current = client;

    useEffect(() => {
        if (loggedOut()) {
            // Whatever an earlier login left is dropped before the next.
            void forgetPending();
            setStatus("logged out");
            const h = setInterval(() => report({ status: "logged out", members: [] }), 1000);
            return () => clearInterval(h);
        }
        boot(setStatus)
            .then((b) => { setClient(b.client); setArch(b.arch); setStatus("ready"); })
            .catch(async (e) => {
                // A wiped fleet no longer knows the stored session: forget
                // it and start over.
                if ((e as { inner?: { code?: string } }).inner?.code === "M_UNKNOWN_TOKEN") {
                    console.warn(`session for ${MXID} rejected, forgetting it`);
                    forgetAll();
                    return;
                }
                setStatus(`error: ${errStr(e)}`);
                setError(errStr(e));
            });
    }, []);

    // Poll for the room and report state: cheap, and immune to missed
    // notifications across the many SDK streams.
    useEffect(() => {
        if (!client) return;
        let busy = false;
        const tick = async () => {
            if (busy) return;
            busy = true;
            try {
                // Hadron: the user's device group, drawn beside the room's.
                const c = client as unknown as { photonDeviceGroup?: () => Promise<string | undefined>; photonExportMls?: (id: string) => Promise<string | undefined> };
                const devicesId = arch === "hadron" ? await c.photonDeviceGroup?.().catch(() => undefined) : undefined;
                const devicesJson = devicesId ? await c.photonExportMls?.(devicesId).catch(() => undefined) : undefined;
                const devices = devicesJson ? JSON.parse(devicesJson) : undefined;
                const r = currentRoom(client, focus, devicesId);
                const key = r ? `${r.id()}/${Membership[r.membership()]}` : undefined;
                if (key !== roomKey) {
                    vm?.dispose?.();
                    setRoom(r);
                    setRoomKey(key);
                    setVm(r ? new RoomViewModel({ room: r, client }) : undefined);
                }
                let ms: { userId: string; membership: string }[] = [];
                let exported: { dag?: unknown; mls?: unknown } = {};
                let resolved: { userId: string; membership: string }[] | undefined;
                if (r) {
                    if (r.membership() === Membership.Joined) ms = await members(r).catch(() => []);
                    exported = await exportRoom(client, arch, r.id()).catch(() => ({}));
                    const mls = exported.mls as { vanilla_mls?: boolean } | undefined;
                    setKind(!hasMls(arch) ? undefined : mls ? (mls.vanilla_mls ? "vanilla MLS" : "DMLS") : undefined);
                    resolved = membersFromDag(exported.dag as Parameters<typeof membersFromDag>[0]);
                }
                // Buttons act on the SDK's view of the room (what the server
                // told us); `resolved` is the client's own resolution, which
                // lepton may still be verifying.
                // Aurora's member list loads once; nudge it when the room's
                // membership moved (photon members arrive over the DAG).
                if (JSON.stringify(ms) !== JSON.stringify(memberList)) vm?.getSnapshot().memberListViewModel.reload();
                setMemberList(ms);
                report({ status, roomId: r?.id(), membership: r ? Membership[r.membership()] : undefined, members: ms, resolved, ...exported, devices, error });
            } finally {
                busy = false;
            }
        };
        const h = setInterval(tick, 1000);
        return () => clearInterval(h);
    }, [client, roomKey, vm, arch, status, error, focus, memberList]);

    // The playground points every pane at the room the creator's pane shows.
    useEffect(() => {
        const onMsg = (m: MessageEvent) => {
            if (m.data?.cmd === "focus") setFocus(m.data.roomId || undefined);
            // A pane that saw the wipe for itself has already logged in to the
            // clean server: forgetting that session would leave the account
            // with a device that made its cross-signing keys and is gone.
            if (m.data?.cmd === "forget" && !(Number(localStorage.getItem(LOGIN_AT_KEY)) > (m.data.since ?? Infinity))) forgetAll();
            // Logging in again is a new device: nothing of the old one is kept.
            if (m.data?.cmd === "login" && loggedOut()) forgetAll(false);
            if (m.data?.cmd === "logout" && !loggedOut()) {
                setStatus("logging out");
                void (clientRef.current?.logout() ?? Promise.resolve()).catch((e) => console.warn("logout:", errStr(e))).then(() => forgetAll(true));
            }
        };
        const onErr = (e: Event) => setError(String((e as CustomEvent).detail).replace(/: unknown error: /, ": "));
        const onStorage = (e: StorageEvent) => { if (e.key === "cyclotron-forget" && e.newValue) location.reload(); };
        window.addEventListener("message", onMsg);
        window.addEventListener("rust-error", onErr);
        window.addEventListener("storage", onStorage);
        return () => { window.removeEventListener("message", onMsg); window.removeEventListener("rust-error", onErr); window.removeEventListener("storage", onStorage); };
    }, []);

    const run = (label: string, f: () => Promise<unknown>) => () => {
        setError(undefined);
        f().catch((e) => { console.error(label, e); setError(`${label}: ${errStr(e)}`); });
    };
    const [vanilla, setVanilla] = useState(false);
    const createRoom = run("create", async () => {
        const c = client as unknown as Record<string, (...a: unknown[]) => Promise<string>>;
        const id = arch === "lepton" ? await c.leptonCreateRoom("Cyclotron", [])
            : hasMls(arch) ? await c.photonCreateRoomWith("Cyclotron", vanilla)
            : await c.photonCreateRoom("Cyclotron");
        setFocus(id);
    });

    const joined = room?.membership() === Membership.Joined;
    const present = new Set(memberList.filter((m) => m.membership === "Join" || m.membership === "Invite").map((m) => m.userId));
    return (
        <div className="cyclotron">
            <div className="cy_bar">
                <strong>{MXID}</strong>
                <span className="cy_status">{status}</span>
                {joined && kind && <span className="cy_status" title="how this room's group is run">{kind}</span>}
                {client && !joined && <button type="button" onClick={createRoom}>new room</button>}
                {client && !joined && hasMls(arch) && <label title="sequenced by the arbiter: no forks, membership frozen without it"><input type="checkbox" checked={vanilla} onChange={(e) => setVanilla(e.target.checked)} /> vanilla MLS</label>}
                {joined && PEERS.filter((p) => !present.has(p)).map((p) => (
                    <button type="button" key={p} onClick={run("invite", () => room!.inviteUserById(p))}>invite {p.split(":")[0]}</button>
                ))}
                {joined && memberList.filter((m) => m.userId !== MXID && (m.membership === "Join" || m.membership === "Invite")).map((m) => (
                    <button type="button" key={m.userId} onClick={run("kick", () => room!.kickUser(m.userId, undefined))}>kick {m.userId.split(":")[0]}</button>
                ))}
                {joined && <button type="button" onClick={run("leave", () => room!.leave())}>leave</button>}
            </div>
            {error && <div className="cy_error" style={{ userSelect: "text", cursor: "text" }}><button style={{ float: "right" }} title="dismiss" onClick={() => setError(undefined)}>×</button>{error}</div>}
            {vm && client ? <div className="cy_room"><Room vm={vm} client={client} /></div> : <div className="cy_empty">{client ? "no room: start one, or wait for an invite" : status === "logged out" ? "logged out" : ""}</div>}
        </div>
    );
}

await uniffiInitAsync();
try {
    initPlatform(
        { logLevel: LogLevel.Info, traceLogPacks: [], extraTargets: ["matrix_sdk::photon", "matrix_sdk::lepton"], writeToStdoutOrSystem: true, writeToFiles: undefined },
        true,
    );
} catch (e) {
    console.warn("initPlatform failed:", e);
}
// (The shared timeline's strings, and its tooltips: as App.tsx gives the main app.)
const i18nApi = await createI18nApi();
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <I18nContext.Provider value={i18nApi}>
        <TooltipProvider>
            <Pane />
        </TooltipProvider>
    </I18nContext.Provider>,
);

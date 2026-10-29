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
 * The same page serves the photon, boson and lepton builds (`arch=`).
 */

import React, { useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import {
    initPlatform,
    LogLevel,
    Membership,
    uniffiInitAsync,
    type ClientInterface,
    type ClientSessionDelegate,
    type RoomInterface,
    type Session,
} from "../index.web";
import { RoomView } from "../Room/RoomView";
import { RoomViewModel } from "../Room/RoomViewModel";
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

type Arch = "photon" | "boson" | "lepton";
/** Which world this bundle was built for; the playground passes it. */
const ARCH = (params.get("arch") ?? "photon") as Arch;

const errStr = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

function report(r: Record<string, unknown>) {
    window.parent?.postMessage({ type: "cyclotron", user: USER, server: SERVER, ...r }, "*");
}

async function boot(setStatus: (s: string) => void): Promise<{ client: ClientInterface; arch: Arch }> {
    const store = new SessionStore();
    const delegate: ClientSessionDelegate = {
        retrieveSessionFromKeychain: (userId: string): Session => {
            const data = store.loadSessionsSync()?.[userId];
            if (!data) throw new Error(`no session for ${userId}`);
            return data.session;
        },
        saveSessionInKeychain: (session: Session): void => store.save(session),
    };
    let client: ClientInterface;
    const existing = (await store.load())?.[MXID];
    if (existing) {
        setStatus("restoring session");
        client = await restoreClient(existing.session, existing.passphrase, existing.storeId, delegate);
    } else {
        setStatus("logging in");
        const built = await createAuthenticationClient(HS, delegate, true);
        await built.client.login(USER, "secret", "cyclotron", undefined);
        validateNativeSlidingSync(built.client);
        store.save(built.client.session(), built.passphrase, built.storeId);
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
    sync.roomListService();
    await sync.start();
    if (arch !== "lepton") {
        const resync = () => (anyClient.photonResync as () => Promise<void>)().catch((e) => console.warn(errStr(e)));
        void resync();
        setInterval(resync, 60_000);
    }
    return { client, arch };
}

/** The room this pane shows: the one we are joined to or invited to. */
function currentRoom(client: ClientInterface): RoomInterface | undefined {
    return client.rooms().find((r) => r.membership() === Membership.Joined || r.membership() === Membership.Invited);
}

async function exportRoom(client: ClientInterface, arch: Arch, roomId: string) {
    const c = client as unknown as Record<string, (id: string) => Promise<string>>;
    const dagJson = arch === "lepton" ? await c.leptonExportRoom?.(roomId) : await c.photonExportRoom?.(roomId);
    const mlsJson = arch === "boson" ? await c.photonExportMls?.(roomId) : undefined;
    return { dag: dagJson ? JSON.parse(dagJson) : undefined, mls: mlsJson ? JSON.parse(mlsJson) : undefined };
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

    useEffect(() => {
        boot(setStatus)
            .then((b) => { setClient(b.client); setArch(b.arch); setStatus("ready"); })
            .catch((e) => { setStatus(`error: ${errStr(e)}`); setError(errStr(e)); });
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
                const r = currentRoom(client);
                const key = r ? `${r.id()}/${Membership[r.membership()]}` : undefined;
                if (key !== roomKey) {
                    vm?.dispose?.();
                    setRoom(r);
                    setRoomKey(key);
                    setVm(r ? new RoomViewModel({ room: r }) : undefined);
                }
                let ms: { userId: string; membership: string }[] = [];
                let exported: { dag?: unknown; mls?: unknown } = {};
                if (r) {
                    if (r.membership() === Membership.Joined) ms = await members(r).catch(() => []);
                    exported = await exportRoom(client, arch, r.id()).catch(() => ({}));
                }
                setMemberList(ms);
                report({ status, roomId: r?.id(), membership: r ? Membership[r.membership()] : undefined, members: ms, ...exported, error });
            } finally {
                busy = false;
            }
        };
        const h = setInterval(tick, 1000);
        return () => clearInterval(h);
    }, [client, roomKey, vm, arch, status, error]);

    // Commands from the playground.
    useEffect(() => {
        const onMsg = (m: MessageEvent) => {
            if (m.data?.cmd === "leaveAll" && client) {
                for (const r of client.rooms()) if (r.membership() !== Membership.Left) void r.leave().catch(() => {});
            }
        };
        window.addEventListener("message", onMsg);
        return () => window.removeEventListener("message", onMsg);
    }, [client]);

    const run = (label: string, f: () => Promise<unknown>) => () => {
        setError(undefined);
        f().catch((e) => { console.error(label, e); setError(`${label}: ${errStr(e)}`); });
    };
    const createRoom = run("create", async () => {
        const c = client as unknown as Record<string, (...a: unknown[]) => Promise<string>>;
        if (arch === "lepton") await c.leptonCreateRoom("Cyclotron", []);
        else await c.photonCreateRoom("Cyclotron");
    });

    const joined = room?.membership() === Membership.Joined;
    const present = new Set(memberList.filter((m) => m.membership === "Join" || m.membership === "Invite").map((m) => m.userId));
    return (
        <div className="cyclotron">
            <div className="cy_bar">
                <strong>{MXID}</strong>
                <span className="cy_status">{status}</span>
                {client && !room && <button type="button" onClick={createRoom}>create room</button>}
                {joined && PEERS.filter((p) => !present.has(p)).map((p) => (
                    <button type="button" key={p} onClick={run("invite", () => room!.inviteUserById(p))}>invite {p.split(":")[0]}</button>
                ))}
                {joined && memberList.filter((m) => m.userId !== MXID && (m.membership === "Join" || m.membership === "Invite")).map((m) => (
                    <button type="button" key={m.userId} onClick={run("kick", () => room!.kickUser(m.userId, undefined))}>kick {m.userId.split(":")[0]}</button>
                ))}
                {joined && <button type="button" onClick={run("leave", () => room!.leave())}>leave</button>}
            </div>
            {error && <div className="cy_error">{error}</div>}
            {vm ? <div className="cy_room"><RoomView roomViewModel={vm} /></div> : <div className="cy_empty">{client ? "no room: waiting for an invite" : ""}</div>}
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
ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(<Pane />);

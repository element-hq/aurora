# aurora

A highly experimental attempt to plug matrix-rust-sdk into the browser (and originally Tauri), in order to
investigate what Element X Web/Desktop could look like.

Try it out at https://element-aurora.netlify.app/ 

![Screenshot 2025-06-06 at 14 12 09](https://github.com/user-attachments/assets/5406ae5d-d9af-426e-bd5d-799e66b8eee1)
![Screenshot 2024-03-11 at 09 56 17](https://github.com/element-hq/aurora/assets/1294269/52b77b95-4434-46bf-8ea2-a00f91988a07)

## Photon (this branch)

This branch drives photon rooms: rooms that exist only on the clients, with
state resolved client-side and events sent as Megolm-encrypted to-device
messages (matrix-rust-sdk-private stack #96, `docs/photon/`).

- "New room" in the room list creates a photon room (prompts for a name and
  optional invitees). The member list's Invite button invites by Matrix id; an
  invited room shows a Join banner.
- Devices must be cross-signed by their owner to send or receive.
- Bindings are built by `./build-wasm-bindings-photon.sh` from an SDK worktree
  at `rust_modules/matrix-rust-sdk` (matrix-rust-sdk-private branch
  `matthew/photon-wasm`: photon plus uniffi 0.31 for ubrn). Its ruma is a
  copy at `rust_modules/ruma-uniffi-0.31` with uniffi lowered to 0.31.
- Any homeserver works. One with Synapse's
  `photon_shared_to_device_enabled` experimental flag lets the SDK upload each
  ciphertext once with a delta recipient list.

## Prereqs

```bash
cargo install wasm-bindgen-cli
pnpm install
```

## To create the bindings

Bindings are currently vendored into the repo, run this to update them,

```bash
./build-wasm-bindings.sh
```

## To run

```bash
pnpm && pnpm dev
```

## To build:

```bash
pnpm build
```

## For tauri

```bash
pnpm tauri dev
pnpm tauri build
```

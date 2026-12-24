# aurora

A highly experimental attempt to plug matrix-rust-sdk into the browser (and originally Tauri), in order to
investigate what Element X Web/Desktop could look like.

Try it out at https://element-aurora.netlify.app/ 

![Screenshot 2025-06-06 at 14 12 09](https://github.com/user-attachments/assets/5406ae5d-d9af-426e-bd5d-799e66b8eee1)
![Screenshot 2024-03-11 at 09 56 17](https://github.com/element-hq/aurora/assets/1294269/52b77b95-4434-46bf-8ea2-a00f91988a07)

## Tachyon (this branch)

This branch is aurora on the [tachyon](https://github.com/element-hq/matrix-rust-sdk-tachyon)
SDK: invisible chats, which are rooms that exist only on the clients (photon),
with membership kept by MLS (hadron). It is what runs at
https://aurora-tachyon.netlify.app.

- "New room" in the room list creates one (it asks for a name and optional
  invitees). The member list's Invite button invites by Matrix id; an invited
  room shows a Join banner.
- Devices must be cross-signed by their owner, and the account's recovery set
  up, to send or receive.
- Any homeserver works.

The generated bindings are committed under `src/generated`, so `pnpm install`
and `pnpm dev` are enough to run it. To rebuild them from the SDK:

```bash
git clone -b matthew/tachyon-wasm https://github.com/element-hq/matrix-rust-sdk-tachyon rust_modules/matrix-rust-sdk
# ruma 0.18.0 with uniffi lowered to 0.31, which is what ubrn supports
git clone https://github.com/ruma/ruma rust_modules/ruma-0.18-uniffi-0.31
git -C rust_modules/ruma-0.18-uniffi-0.31 checkout cc0bdeae8
sed -i.bak 's/^uniffi = { version = "0.32.0"/uniffi = { version = "0.31"/' rust_modules/ruma-0.18-uniffi-0.31/Cargo.toml
CARGO_TARGET_WASM32_UNKNOWN_UNKNOWN_RUSTFLAGS='--cfg getrandom_backend="wasm_js"' ./build-wasm-bindings-photon.sh
```

`matthew/tachyon-wasm` is the SDK's `matthew/tachyon` plus one commit that
makes it build for the browser with ubrn (uniffi 0.31, no folder transport).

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

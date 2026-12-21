# One command per job. Needs Rust (wasm32v1-none target), Stellar CLI 30.0.1 and Node 22.12+.
.PHONY: wasm test fixtures measure demo

wasm:
	stellar contract build

test: wasm
	cargo test --release --workspace

fixtures:
	node scripts/fetch-bundles.mjs

measure: wasm
	cargo test --release -p lock-core --test real_bundles -- --nocapture
	cargo test --release -p verifier --test onchain_cost -- --nocapture
	node scripts/measure.mjs
	node scripts/numbers-extra.mjs

demo:
	node scripts/deploy-testnet.mjs --members 200
	node scripts/attacks.mjs

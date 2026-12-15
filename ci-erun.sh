set -e
export HOME=$PWD/.h; mkdir -p $HOME
curl -sSf https://sh.rustup.rs | sh -s -- -y -q --profile minimal --default-toolchain stable >/dev/null 2>&1
export PATH=$HOME/.cargo/bin:$PATH
rustup target add wasm32v1-none >/dev/null 2>&1
curl -sSL https://github.com/stellar/stellar-cli/releases/download/v30.0.1/stellar-cli-30.0.1-x86_64-unknown-linux-gnu.tar.gz | tar xz -C $HOME/.cargo/bin
stellar contract build --package provenance-account 2>&1 | grep -E "error|Build Complete"
cargo test --release -p provenance-account 2>&1 | grep -E "^error|^test |test result|panicked|-->" | head -30
mkdir -p out && cp target/wasm32v1-none/release/provenance_account.wasm out/
rm -rf .h target

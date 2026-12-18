#!/usr/bin/env bash
# Pins a directory to IPFS with Omnipin and points an ENS name's contenthash at it.
#
#   ENS_NAME=name.eth [SAFE_ADDRESS=0x...] omnipin-deploy.sh <dir>
#
# This wraps Omnipin instead of calling `omnipin deploy --ens` because of two
# things Omnipin 4.0.1 does:
#   - A contenthash transaction that never confirms is only logged, and the
#     command still exits 0, so the job went green without a deploy.
#   - It signs with the wallet's latest nonce, and every 10102 site shares one
#     deploy wallet. Two sites pushed together sign the same nonce: one
#     transaction is mined and the other can never be.
#
# The job now fails unless the update is confirmed. The transaction is sent
# again only when the earlier one is provably dead: it has no receipt, the node
# no longer knows it, and the wallet nonce has moved past the nonce it was
# signed with. A transaction that may still be pending is never resent, so a
# retry cannot double-send or replace a live one.
#
# The log lines parsed below are those of the pinned Omnipin version.
set -euo pipefail

DIR="${1:?usage: omnipin-deploy.sh <dir>}"
: "${ENS_NAME:?ENS_NAME is required}"

# Omnipin's default mainnet RPC, so both read the same view of the chain.
RPC_URL="${ETH_RPC_URL:-https://ethereum-rpc.publicnode.com}"
MAX_SENDS="${MAX_SENDS:-3}"
POLL_SECONDS="${POLL_SECONDS:-15}"
POLL_LIMIT="${POLL_LIMIT:-40}"
# Consecutive polls that must agree before a transaction is called dead. Three
# polls span several blocks, which also covers a lagging RPC backend.
DEAD_POLLS=3

safe_args=()
if [ -n "${SAFE_ADDRESS:-}" ]; then
  safe_args=(--safe "$SAFE_ADDRESS")
fi

work="$(mktemp -d)"

# Prints the JSON-RPC result as compact JSON ("null" when the node has no such
# object), or nothing when the call failed. A failed call never counts as proof.
rpc() {
  curl -sS -m 20 -H 'content-type: application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":$2}" \
    "$RPC_URL" 2>/dev/null |
    jq -c 'if type == "object" and has("result") then .result else empty end' 2>/dev/null || true
}

# Prints the wallet's mined transaction count in decimal, or nothing.
wallet_nonce() {
  local hex
  hex="$(rpc eth_getTransactionCount "[\"$1\",\"latest\"]" | tr -d '"')"
  if [[ "$hex" =~ ^0x[0-9a-fA-F]+$ ]]; then
    echo "$((hex))"
  fi
}

omnipin deploy "$DIR" --strict 2>&1 | tee "$work/upload.log"
CID="$(grep -oE 'Root CID: [A-Za-z0-9]+' "$work/upload.log" | tail -n 1 | cut -d' ' -f3 || true)"
if [ -z "$CID" ]; then
  echo "::error::Omnipin did not report a Root CID, so there is nothing to point $ENS_NAME at."
  exit 1
fi

for send in $(seq 1 "$MAX_SENDS"); do
  log="$work/ens-$send.log"
  : >"$log"
  echo
  echo "Updating the contenthash of $ENS_NAME to $CID (send $send of $MAX_SENDS)"
  omnipin ens "$CID" "$ENS_NAME" "${safe_args[@]}" --verbose >"$log" 2>&1 &
  omnipin_pid=$!
  tail -n +1 --pid="$omnipin_pid" -f "$log" &
  tail_pid=$!

  # The wallet nonce read after the transaction is announced is an upper bound
  # on the nonce it was signed with. Omnipin blocks while it waits, so the
  # nonce is sampled from here.
  wallet=""
  nonce_at_send=""
  while kill -0 "$omnipin_pid" 2>/dev/null; do
    if [ -z "$nonce_at_send" ] && grep -q 'Transaction pending' "$log"; then
      wallet="$(grep -oE 'Validating transaction for wallet 0x[0-9a-fA-F]{40}' "$log" | grep -oE '0x[0-9a-fA-F]{40}' | head -n 1 || true)"
      if [ -n "$wallet" ]; then
        nonce_at_send="$(wallet_nonce "$wallet")"
      fi
    fi
    sleep 1
  done
  wait "$omnipin_pid" || true
  wait "$tail_pid" || true

  if grep -qE 'Transaction succeeded|Transaction proposed to a Safe wallet' "$log"; then
    exit 0
  fi

  tx="$(grep -oE 'Transaction pending: [^ ]*/tx/0x[0-9a-fA-F]{64}' "$log" | tail -n 1 | grep -oE '0x[0-9a-fA-F]{64}$' || true)"
  if [ -z "$tx" ]; then
    echo "::error::The contenthash update for $ENS_NAME failed before a transaction was announced. Nothing was resent. The live site is unchanged."
    exit 1
  fi

  echo "Omnipin stopped waiting for $tx. Checking what happened to it."
  dead=0
  latest=""
  for _ in $(seq 1 "$POLL_LIMIT"); do
    # Nonce first, receipt second: if the transaction is mined in between, the
    # receipt shows it.
    latest=""
    if [ -n "$wallet" ]; then
      latest="$(wallet_nonce "$wallet")"
    fi
    receipt="$(rpc eth_getTransactionReceipt "[\"$tx\"]")"
    known="$(rpc eth_getTransactionByHash "[\"$tx\"]")"

    if [ -n "$receipt" ] && [ "$receipt" != "null" ]; then
      if [ "$(jq -r '.status' <<<"$receipt")" = "0x1" ]; then
        echo "Transaction succeeded (confirmed after Omnipin stopped waiting): $tx"
        exit 0
      fi
      echo "::error::Transaction $tx reverted. The live site is unchanged."
      exit 1
    fi

    if [ "$receipt" = "null" ] && [ "$known" = "null" ] &&
      [ -n "$nonce_at_send" ] && [ -n "$latest" ] && [ "$latest" -gt "$nonce_at_send" ]; then
      dead=$((dead + 1))
    else
      dead=0
    fi
    if [ "$dead" -ge "$DEAD_POLLS" ]; then
      break
    fi
    sleep "$POLL_SECONDS"
  done

  if [ "$dead" -lt "$DEAD_POLLS" ]; then
    echo "::error::Transaction $tx is neither confirmed nor provably dead, so it was not resent. The live site is unchanged unless it is mined later. Check it on Etherscan before running the deploy again."
    exit 1
  fi

  echo "::warning::Transaction $tx can no longer be mined: the deploy wallet nonce moved from $nonce_at_send to $latest, so another transaction from the same wallet took its nonce."
done

echo "::error::The contenthash update for $ENS_NAME lost its nonce $MAX_SENDS times in a row. The live site is unchanged. Run the deploy again once no other site is deploying."
exit 1

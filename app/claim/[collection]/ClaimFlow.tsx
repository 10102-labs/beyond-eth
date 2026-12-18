'use client';

import { useState, useEffect } from 'react';
import { useAccount, useReadContract, useWriteContract, useWaitForTransactionReceipt } from 'wagmi';
import { ConnectButton } from '@rainbow-me/rainbowkit';
import { normalize } from 'viem/ens';
import { formatEther, keccak256, toHex, zeroAddress } from 'viem';
import { REGISTRAR_ADDRESSES, registrarAbi, parentsAbi, ENS8004_URL, type RegistrarVersion } from '@/lib/registrar';
import { LinkWallet } from './LinkWallet';
import { EmailCapture } from './EmailCapture';

export function ClaimFlow({
  parentName,
  parentNode,
  registrar,
}: {
  parentName: string;
  parentNode: `0x${string}`;
  registrar: RegistrarVersion;
}) {
  const REGISTRAR_ADDRESS = REGISTRAR_ADDRESSES[registrar];
  const { address, isConnected } = useAccount();
  const [raw, setRaw] = useState('');
  const [label, setLabel] = useState('');
  const [labelError, setLabelError] = useState('');

  // Debounce + ENSIP-15 normalize the typed label.
  useEffect(() => {
    const t = setTimeout(() => {
      const v = raw.trim().toLowerCase();
      if (!v) {
        setLabel('');
        setLabelError('');
        return;
      }
      try {
        const n = normalize(v);
        if (n.includes('.')) {
          setLabel('');
          setLabelError('one label only, no dots');
        } else {
          setLabel(n);
          setLabelError('');
        }
      } catch {
        setLabel('');
        setLabelError('invalid characters');
      }
    }, 300);
    return () => clearTimeout(t);
  }, [raw]);

  // Non-blocking: used only to phrase the "unavailable" message correctly.
  const { data: parentCfg } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: parentsAbi[registrar],
    functionName: 'parents',
    args: [parentNode],
  });
  const parentEnabled = parentCfg ? parentCfg[0] : false;

  const { data: isAvail, isLoading: checkingAvail } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: registrarAbi,
    functionName: 'available',
    args: [parentNode, label],
    query: { enabled: !!label },
  });

  // available() is also false for labels the registrar holds back, which nobody owns.
  const { data: isReserved, isLoading: checkingReserved } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: registrarAbi,
    functionName: 'reserved',
    args: [parentNode, keccak256(toHex(label))],
    query: { enabled: !!label && isAvail === false },
  });

  const { data: price } = useReadContract({
    address: REGISTRAR_ADDRESS,
    abi: registrarAbi,
    functionName: 'priceOf',
    args: [parentNode, label, address ?? zeroAddress],
    query: { enabled: !!label && isAvail === true },
  });

  const { writeContract, data: hash, isPending, error: writeError } = useWriteContract();
  const { isLoading: confirming, isSuccess } = useWaitForTransactionReceipt({ hash });

  const fullName = label ? `${label}.${parentName}` : '';
  const priceLabel = price === undefined ? '' : price === 0n ? 'free' : `${formatEther(price)} ETH`;

  function claim() {
    if (!address || price === undefined) return;
    writeContract({
      address: REGISTRAR_ADDRESS,
      abi: registrarAbi,
      functionName: 'register',
      args: [parentNode, label, address],
      value: price,
    });
  }

  if (isSuccess) {
    return (
      <div className="card">
        <div className="success">
          <div style={{ fontSize: 20, fontWeight: 700, marginBottom: 8 }}>{fullName} is yours.</div>
          <div className="muted" style={{ marginBottom: 12 }}>
            It is in your wallet now{address ? ` (${address.slice(0, 6)}…${address.slice(-4)})` : ''}.
          </div>
          {registrar === 'v1' && address && <LinkWallet name={fullName} owner={address} />}
          {registrar === 'v2' && (
          <div className="muted" style={{ marginBottom: 12 }}>
            It already points to your address. Add an avatar or website in the{' '}
            <a href={`https://app.ens.domains/${fullName}`} target="_blank" rel="noopener noreferrer">
              ENS app
            </a>
            .
          </div>
          )}
          <a href={ENS8004_URL} target="_blank" rel="noopener noreferrer">
            Make it a verifiable AI agent →
          </a>
          <EmailCapture source={`${parentName.split('.')[0]}-claim`} />
        </div>
      </div>
    );
  }

  const canClaim = !!label && isAvail === true && price !== undefined && !isPending && !confirming;

  return (
    <div className="card">
      {isConnected && (
        <div className="account-row">
          <ConnectButton showBalance={false} chainStatus="none" accountStatus="address" />
        </div>
      )}
      <div className="field">
        <input
          value={raw}
          onChange={(e) => setRaw(e.target.value)}
          placeholder="yourname"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          aria-label="Desired name"
        />
        <span className="suffix">.{parentName}</span>
      </div>

      <div className="status">
        {labelError && <span className="no">{labelError}</span>}
        {!labelError && label && checkingAvail && <span className="muted">Checking {fullName}…</span>}
        {!labelError && label && isAvail === true && price !== undefined && (
          <span className="ok">
            {fullName} is available for {priceLabel}
            {price === 0n && (
              <span className="muted"> · included with your Computing Legacy membership</span>
            )}
          </span>
        )}
        {!labelError && label && isAvail === false && parentEnabled && checkingReserved && (
          <span className="muted">Checking {fullName}…</span>
        )}
        {!labelError && label && isAvail === false && parentEnabled && !checkingReserved && (
          <span className="no">
            {fullName} is {isReserved === true ? 'reserved' : isReserved === false ? 'taken' : 'not available'}
          </span>
        )}
        {!labelError && label && isAvail === false && !parentEnabled && (
          <span className="muted">Registration opens at launch</span>
        )}
      </div>

      {!isConnected ? (
        <div className="connect-row">
          <ConnectButton />
        </div>
      ) : (
        <button className="cta" disabled={!canClaim} onClick={claim}>
          {isPending
            ? 'Confirm in wallet…'
            : confirming
              ? 'Minting…'
              : canClaim
                ? `Claim ${fullName} for ${priceLabel}`
                : 'Claim'}
        </button>
      )}

      {writeError && (
        <div className="status no">{(writeError as { shortMessage?: string }).shortMessage || 'Transaction failed'}</div>
      )}
    </div>
  );
}

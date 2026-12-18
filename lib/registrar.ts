import { parseAbi } from 'viem';
import { mainnet } from 'wagmi/chains';

export type RegistrarVersion = 'v1' | 'v2';

/**
 * Beyond subname registrars (mainnet). Each collection names the one it mints through:
 * - v2: SubnameRegistrarV2 (ENSv2). Mints into the parent's ENSv2 registry and gives
 *   every name its own resolver, owned by the buyer and already pointing at them.
 * - v1: the original NameWrapper registrar, for parents still on ENSv1 (miami.eth, held
 *   back by older unwrapped subnames the ENS app cannot carry over yet). Sets a resolver
 *   but no address record, so the success card offers LinkWallet.
 */
export const REGISTRAR_ADDRESSES: Record<RegistrarVersion, `0x${string}`> = {
  v1: '0x16ebaA4A7f29E6c44DC344A4b81d78995C67ecD0',
  v2: '0x852ACdfC9B63C52B651EadbfF320312F93b65Ca1',
};
export const CHAIN = mainnet;

/** Functions with identical signatures on both registrars. */
export const registrarAbi = parseAbi([
  'function available(bytes32 parentNode, string label) view returns (bool)',
  'function priceOf(bytes32 parentNode, string label, address buyer) view returns (uint256)',
  'function reserved(bytes32 parentNode, bytes32 labelHash) view returns (bool)',
  'function register(bytes32 parentNode, string label, address owner) payable',
]);

/** parents() differs: v1 also returns a ttl. */
export const parentsAbi = {
  v1: parseAbi(['function parents(bytes32) view returns (bool enabled, uint64 ttl, uint256 standardPrice, uint256 memberFreeQuota)']),
  v2: parseAbi(['function parents(bytes32) view returns (bool enabled, uint256 standardPrice, uint256 memberFreeQuota)']),
} as const;

/** Index of standardPrice in the parents() tuple. */
export const STANDARD_PRICE_INDEX: Record<RegistrarVersion, 1 | 2> = { v1: 2, v2: 1 };

/**
 * ENS v1 registry, for v1 collections' LinkWallet. Write paths read a name's resolver
 * here, not from the UniversalResolver: since ENSv2 the UR answers unmigrated names
 * through a read-only fallback contract that cannot take setAddr.
 */
export const ENS_REGISTRY = '0x00000000000C2E074eC69A0dFb2997BA6C7d2e1e' as const;

export const ensRegistryAbi = parseAbi(['function resolver(bytes32 node) view returns (address)']);

export const resolverAbi = parseAbi([
  'function addr(bytes32 node) view returns (address)',
  'function setAddr(bytes32 node, address a)',
]);

/** Post-mint: turn the new name into a verifiable onchain AI agent (Unruggable's app). */
export const ENS8004_URL = 'https://ens8004.xyz';

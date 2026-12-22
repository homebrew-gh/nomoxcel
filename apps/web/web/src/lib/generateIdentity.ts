import { schnorr } from "@noble/secp256k1";
import { bech32 } from "@scure/base";

export type GeneratedIdentity = {
  nsec: string;
  npub: string;
};

/** Generate a fresh Nostr keypair for a private NoMoXcel identity (client-side only). */
export function generateIdentity(): GeneratedIdentity {
  const { secretKey, publicKey } = schnorr.keygen();
  return {
    nsec: bech32.encode("nsec", bech32.toWords(secretKey)),
    npub: bech32.encode("npub", bech32.toWords(publicKey)),
  };
}

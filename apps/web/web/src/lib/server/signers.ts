/** Who signs the sign-in: a browser extension (NIP-07) or a remote signer (NIP-46). */
export type Template = { kind: number; created_at: number; tags: string[][]; content: string };
export type Signer = { signEvent: (event: Template) => Promise<unknown> };

/** The browser's Nostr extension, if there is one. */
export function extension(): Signer | null {
  const nostr = (window as { nostr?: Signer }).nostr;
  return nostr ? { signEvent: (e) => nostr.signEvent(e) } : null;
}

/**
 * Connect to a remote signer by its `bunker://` link, for one sign-in. Only the sign-in goes over
 * the link's relay: a one-minute challenge, encrypted to the signer.
 */
export async function withBunker<T>(link: string, onAuth: (url: string) => void, use: (s: Signer) => Promise<T>): Promise<T> {
  const [{ generateSecretKey }, { BunkerSigner, parseBunkerInput }] = await Promise.all([import("nostr-tools/pure"), import("nostr-tools/nip46")]);
  const pointer = link.trim().startsWith("bunker://") ? await parseBunkerInput(link.trim()) : null;
  if (!pointer?.relays.length) throw new Error("That isn't a signer link. It starts with bunker://");
  const signer = BunkerSigner.fromBunker(generateSecretKey(), pointer, { onauth: onAuth, timeout: 60_000 });
  try {
    await signer.connect({ name: "NoMoXcel", url: location.origin });
    return await use(signer);
  } catch (e) {
    // The library rejects with plain text.
    throw typeof e === "string" ? new Error(`The signer answered: ${e}`) : e;
  } finally {
    await signer.close();
  }
}

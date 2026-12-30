/** The person's own settings for this household, which follow them between browsers. */
import { ApiError } from "../apiError";
import type { Sender } from "./records";

type Kept = { preferences: Record<string, unknown>; version: number };

export const makePreferences = (send: Sender, slug: string) => {
  const path = `/households/${encodeURIComponent(slug)}/preferences`;
  const read = () => send<Kept>(path);
  return {
    get: async (key: string): Promise<unknown> => (await read()).preferences[key],
    /** A save replaces everything, so the rest is read first and sent back as it was. */
    set: async (key: string, value: unknown): Promise<void> => {
      for (let tries = 0; ; tries++) {
        const now = await read();
        try {
          return void (await send(path, { method: "PUT", json: { preferences: { ...now.preferences, [key]: value }, expected_version: now.version } }));
        } catch (e) {
          // Another browser saved in between: read again.
          if (!(e instanceof ApiError) || e.status !== 409 || tries >= 2) throw e;
        }
      }
    },
  };
};

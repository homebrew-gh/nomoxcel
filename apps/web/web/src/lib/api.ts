/** The bitcoin price and its history, from NoMoXcel's own server. */
import { send } from "./server/http";

export type BtcHistoryPoint = {
  timestamp_millis: number;
  price_usd_per_btc: number;
};

export const api = {
  btcPrice: async (): Promise<{ usd: number }> => ({
    usd: Number((await send<{ usd: string }>("/btc/price")).usd),
  }),
  btcHistory: async (fromMs: number): Promise<{ points: BtcHistoryPoint[] }> => {
    const from = new Date(fromMs).toISOString().slice(0, 10);
    const { days } = await send<{ days: { date: string; usd: string }[] }>(`/btc/history?from=${from}`);
    return {
      points: days.map((day) => ({ timestamp_millis: Date.parse(`${day.date}T00:00:00Z`), price_usd_per_btc: Number(day.usd) })),
    };
  },
};

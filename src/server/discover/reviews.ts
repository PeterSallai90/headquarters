// The review store (ADR 0013 rule 8): the server keeps what a scan found, so "Add selected" sends only ids and the
// page can never name a folder. In memory only; at most 5 reviews, each for 30 minutes.
import crypto from "node:crypto";
import type { ScanRow } from "../../shared/api.ts";
import type { Project } from "../registry.ts";

export const MAX_REVIEWS = 5;
export const REVIEW_MS = 30 * 60_000;

/** A row of the review and, for an addable row, the registry entry it would write (with its real folder). */
export interface ReviewRow {
  row: ScanRow;
  entry: Project | null;
}
export interface Review {
  id: string;
  createdAt: number;
  rows: Map<string, ReviewRow>;
}
export interface ReviewStore {
  put(rows: ReviewRow[]): string;
  /** null for an unknown or expired review. */
  get(id: string): Review | null;
}

export function createReviewStore(now: () => Date): ReviewStore {
  let reviews: Review[] = [];
  const purge = () => {
    const t = now().getTime();
    reviews = reviews.filter((r) => t - r.createdAt <= REVIEW_MS).slice(-MAX_REVIEWS);
  };
  return {
    put(rows) {
      purge();
      const review: Review = {
        id: crypto.randomUUID(),
        createdAt: now().getTime(),
        rows: new Map(rows.map((r) => [r.row.rowId, r])),
      };
      reviews.push(review);
      reviews = reviews.slice(-MAX_REVIEWS);
      return review.id;
    },
    get(id) {
      purge();
      return reviews.find((r) => r.id === id) ?? null;
    },
  };
}

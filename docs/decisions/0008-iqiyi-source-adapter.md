# ADR 0008: Add iQiyi as a Vetted Chinese Source Adapter

## Status

Accepted - 2026-10-26

## Context

Some NovelPing works have an official public Chinese source on iQiyi but no
Kujiang counterpart. The existing evidence-first resolver must remain strict:
adding a provider must not turn title similarity into an unverified match.

## Decision

Add an `iqiyi` adapter for only public HTTPS pages on `wenxue.iqiyi.com`:

- canonical book identities use `book/detail-<book-id>.html`;
- chapter imports use `book/reader-<book-id>-<chapter-id>.html`;
- catalog discovery follows the official numbered `book/catalog-<book-id>-<page>.html`
  pages, validates list position plus each available leading chapter number, and
  rejects incomplete or oversized sequences;
- normal requests use timeouts, per-response size limits, manual redirect
  validation, no credentials, no cookies, and no client-side execution; and
- only a manually vetted source identity can become a resolver candidate. The
  same 95-point evidence rule remains unchanged.

The resolver version changes to invalidate previous unresolved attempts, because
their provider set did not include iQiyi. This permits a newly added trusted
iQiyi identity to be evaluated rather than replaying the older negative result.

## Consequences

The catalog and import job continue to use their existing durable ordering,
retry, pause, and provenance flows. InkTrail does not search iQiyi broadly,
bypass paid chapters, use an automated browser, or claim a source match without
the required declared aliases and exact chapter evidence.

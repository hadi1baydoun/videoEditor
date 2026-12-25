import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Store } from '../../packages/core/store.js';
import { ApprovalStore } from '../../packages/approvals/store.js';
import { CreditLedger } from '../../packages/approvals/ledger.js';

const id = z.string().uuid();

/** Registered under the application's existing local session and CSRF hooks. */
export function registerApprovals(app: FastifyInstance, store: Store, changed: () => void) {
  const approvals = new ApprovalStore(store), ledger = new CreditLedger(approvals);
  // No request may be retried after a crash at the provider boundary.
  ledger.recoverInterrupted();
  app.get<{ Params: { id: string } }>('/api/projects/:id/approvals', async req => approvals.state(id.parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/projects/:id/approvals', async req => {
    const result = approvals.approve(id.parse(req.params.id), req.body); changed(); return result;
  });
  app.get<{ Params: { id: string } }>('/api/projects/:id/credits', async req => ledger.state(id.parse(req.params.id)));
  app.post<{ Params: { id: string } }>('/api/projects/:id/credits/test-policy', async req => {
    const result = ledger.setMonthlyPolicy(id.parse(req.params.id), req.body); changed(); return result;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/credit-permits', async req => {
    const result = ledger.createPermit(id.parse(req.params.id), req.body); changed(); return result;
  });
  app.post<{ Params: { id: string } }>('/api/projects/:id/credit-reservations', async req => {
    const result = ledger.prepare(id.parse(req.params.id), req.body); changed(); return result;
  });
  // No client route can mark SENT, report usage, release an uncertain charge,
  // register a format artifact, unlock OWNER permits, or call ElevenLabs.
  return { approvals, ledger };
}

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { AppError } from '../core/contracts.js';
import { ApprovalStore, approvalTransaction } from './store.js';
import { MonthlyPolicyRequest, PermitRequest, ReservationRequest, credits, digest, type ActorKind, type CreditPermit, type CreditPolicy, type CreditReservation } from './contracts.js';

const parse = <T>(row: unknown): T => JSON.parse(String((row as { json: string }).json));
const held = (item: CreditReservation) => ['PREPARED', 'SENT', 'UNKNOWN'].includes(item.state);
const charge = (item: CreditReservation) => held(item) ? item.reservedCredits : item.actualCredits ?? item.reservedCredits;
const Receipt = z.object({ outcome: z.enum(['SUCCEEDED', 'FAILED']), actualCredits: credits,
  providerRequestId: z.string().trim().min(1).max(256), receiptHash: digest }).strict();
export type CreditReceipt = z.infer<typeof Receipt>;

/** Durable accounting only. This class never calls a provider or retries a request. */
export class CreditLedger {
  readonly store;
  constructor(public approvals: ApprovalStore, private clock: () => Date = () => new Date(),private ownerAuthorization?:(projectId:string)=>void) { this.store = approvals.store; }
  private timestamp() { return this.clock().toISOString(); }
  private month() { return this.timestamp().slice(0, 7); }
  private testActor(projectId: string): ActorKind {
    const actor = this.approvals.actor(projectId);
    if (actor !== 'TEST') {if(!this.ownerAuthorization)throw new AppError('PAID_VOICE_LOCKED', 'Real paid voice requires verified voice rights, trusted plan approval and an explicit owner allowance. Generation is locked.', 409);this.ownerAuthorization(projectId);}
    return actor;
  }
  policy(actor: ActorKind) { const row = this.store.db.prepare('SELECT json FROM credit_policies WHERE actor_kind=?').get(actor); return row ? parse<CreditPolicy>(row) : null; }
  permits(projectId: string) { this.store.project(projectId); return this.store.db.prepare('SELECT json FROM credit_permits WHERE project_id=? ORDER BY rowid').all(projectId).map(row => parse<CreditPermit>(row)); }
  reservations(actor?: ActorKind) { return (actor ? this.store.db.prepare('SELECT json FROM credit_reservations WHERE actor_kind=? ORDER BY rowid').all(actor) : this.store.db.prepare('SELECT json FROM credit_reservations ORDER BY rowid').all()).map(row => parse<CreditReservation>(row)); }
  reservation(id: string) { const row = this.store.db.prepare('SELECT json FROM credit_reservations WHERE id=?').get(id); if (!row) throw new AppError('RESERVATION_NOT_FOUND', 'Credit reservation was not found.', 404); return parse<CreditReservation>(row); }
  private permit(projectId: string, id: string) { const result = this.permits(projectId).find(item => item.id === id); if (!result) throw new AppError('PERMIT_NOT_FOUND', 'Credit permit does not belong to this project.', 404); return result; }
  private validatePermit(permit: CreditPermit) {
    this.testActor(permit.projectId);
    this.approvals.currentVersion(permit.projectId, permit.versionId, permit.planHash);
    const approval = this.approvals.require(permit.projectId, permit.versionId, 'PLAN');
    if (approval.id !== permit.planApprovalId || approval.actorKind !== permit.actorKind) throw new AppError('STALE_PERMIT', 'This credit permit refers to a different plan approval.', 409);
    if (Date.parse(permit.expiresAt) <= this.clock().getTime()) throw new AppError('PERMIT_EXPIRED', 'The explicit credit permit has expired.', 409);
  }
  private usedMonth(actor: ActorKind) {
    // Unresolved requests from earlier months remain encumbered. UTC rollover
    // never turns an unknown charge into new spendable allowance.
    return this.reservations(actor).filter(item => held(item) || item.month === this.month()).reduce((sum, item) => sum + charge(item), 0);
  }
  state(projectId: string) {
    const actor = this.approvals.actor(projectId), records = this.reservations(actor);
    return { evidenceClass: this.store.project(projectId).evidenceClass, actorKind: actor, service: 'ELEVENLABS', unit: 'CREDITS', calendar: 'UTC', month: this.month(),
      policy: this.policy(actor), encumberedCredits: this.usedMonth(actor), permits: this.permits(projectId),
      reservations: records.filter(item => item.projectId === projectId), generationEnabled: false, realPaidVoiceStatus: 'LOCKED',
      reconciliationRequired: records.some(item => item.state === 'UNKNOWN' || item.overrun) };
  }
  setMonthlyPolicy(projectId: string, input: unknown): CreditPolicy {
    const body = MonthlyPolicyRequest.parse(input);
    return approvalTransaction(this.store,() => {
      const actorKind = this.testActor(projectId), prior = this.policy(actorKind);
      if(body.action!==(actorKind==='TEST'?'AUTHORIZE_TEST_MONTHLY_CEILING':'AUTHORIZE_MONTHLY_CEILING'))throw new AppError('CREDIT_ACTOR_MISMATCH','The credit authorization must identify the actual owner or test actor.',409);
      if ((prior?.revision ?? 0) !== body.expectedRevision) throw new AppError('STALE_CREDIT_POLICY', 'Another action changed this credit ceiling. Refresh before authorizing it.', 409);
      if (this.usedMonth(actorKind) > body.ceilingCredits) throw new AppError('CEILING_BELOW_COMMITMENTS', 'This ceiling is below already charged or reserved credits.', 409);
      const value: CreditPolicy = { schemaVersion: '1.0', service: 'ELEVENLABS', actorKind, ceilingCredits: body.ceilingCredits, revision: (prior?.revision ?? 0) + 1, createdAt: this.timestamp(), action: body.action, calendar: 'UTC' };
      this.store.db.prepare('INSERT INTO credit_policies VALUES(?,?) ON CONFLICT(actor_kind) DO UPDATE SET json=excluded.json').run(actorKind, JSON.stringify(value));
      this.store.audit(actorKind==='TEST'?'TEST_CREDIT_POLICY_AUTHORIZED':'OWNER_CREDIT_POLICY_AUTHORIZED', value); return value;
    })();
  }
  createPermit(projectId: string, input: unknown): CreditPermit {
    const body = PermitRequest.parse(input);
    return approvalTransaction(this.store,() => {
      const actorKind = this.testActor(projectId);
      if(body.action!==(actorKind==='TEST'?'AUTHORIZE_TEST_CREDIT_PERMIT':'AUTHORIZE_CREDIT_PERMIT'))throw new AppError('CREDIT_ACTOR_MISMATCH','The credit authorization must identify the actual owner or test actor.',409);
      this.approvals.currentVersion(projectId, body.versionId, body.planHash, body.expectedLatestVersionId);
      const approved = this.approvals.require(projectId, body.versionId, 'PLAN');
      if (approved.id !== body.planApprovalId) throw new AppError('STALE_PLAN_APPROVAL', 'The permit must refer to this exact plan approval.', 409);
      const policy = this.policy(actorKind);
      if (!policy) throw new AppError('CREDIT_CEILING_REQUIRED', 'An explicit monthly credit ceiling is required. No default allowance exists.', 409);
      if (body.limitCredits > policy.ceilingCredits) throw new AppError('PERMIT_EXCEEDS_CEILING', 'The per-request permit exceeds the monthly ceiling.', 409);
      const remaining = Date.parse(body.expiresAt) - this.clock().getTime();
      if (remaining <= 0 || remaining > 31 * 86400_000) throw new AppError('INVALID_PERMIT_EXPIRY', 'Choose an expiry within the next 31 days.');
      const value: CreditPermit = { schemaVersion: '1.0', id: randomUUID(), projectId, versionId: body.versionId, planHash: body.planHash,
        planApprovalId: body.planApprovalId, actorKind, service: 'ELEVENLABS', unit: 'CREDITS', requestHash: body.requestHash,
        limitCredits: body.limitCredits, createdAt: this.timestamp(), expiresAt: body.expiresAt, action: body.action };
      this.store.db.prepare('INSERT INTO credit_permits VALUES(?,?,?,?)').run(value.id, projectId, body.planApprovalId, JSON.stringify(value));
      this.store.audit(actorKind==='TEST'?'TEST_CREDIT_PERMIT_AUTHORIZED':'OWNER_CREDIT_PERMIT_AUTHORIZED', value); return value;
    })();
  }
  prepare(projectId: string, input: unknown): CreditReservation {
    const body = ReservationRequest.parse(input);
    return approvalTransaction(this.store,() => {
      const permit = this.permit(projectId, body.permitId);
      const prior = this.store.db.prepare('SELECT json FROM credit_reservations WHERE permit_id=? AND operation_id=?').get(permit.id, body.operationId);
      if (prior) {
        const value = parse<CreditReservation>(prior);
        if (value.requestHash !== body.requestHash || value.estimatedCredits !== body.estimatedCredits || value.reservedCredits !== body.reservedCredits || value.retryOf !== (body.retryOf ?? null)) throw new AppError('RESERVATION_CONFLICT', 'This operation ID is already bound to different request content or credits.', 409);
        return value;
      }
      this.validatePermit(permit);
      if (permit.requestHash !== body.requestHash) throw new AppError('PERMIT_REQUEST_MISMATCH', 'The exact text, voice, model or settings differ from the authorized request.', 409);
      const policy = this.policy(permit.actorKind);
      if (!policy) throw new AppError('CREDIT_CEILING_REQUIRED', 'An explicit monthly credit ceiling is required.', 409);
      const all = this.reservations(permit.actorKind);
      if (all.some(item => item.overrun)) throw new AppError('CREDIT_OVERRUN_REQUIRES_REVIEW', 'Reported usage exceeded a reserved bound. Further requests require accounting review.', 409);
      const same = all.filter(item => item.requestHash === body.requestHash);
      if (same.some(item => item.state !== 'FAILED')) throw new AppError('REQUEST_ALREADY_RESERVED', 'This exact request already has a reservation or result. Reuse it; unknown requests cannot be retried.', 409);
      if (same.length) {
        const last = same.at(-1)!;
        if (last.id !== body.retryOf || last.projectId !== projectId) throw new AppError('EXPLICIT_RETRY_REQUIRED', 'A retry must explicitly refer to the latest known failed request.', 409);
      } else if (body.retryOf) throw new AppError('INVALID_RETRY', 'This request has no matching known failure to retry.', 409);
      const permitUsed = all.filter(item => item.permitId === permit.id).reduce((sum, item) => sum + charge(item), 0);
      if (permitUsed + body.reservedCredits > permit.limitCredits) throw new AppError('PERMIT_EXHAUSTED', 'This reservation exceeds the approved per-request credit bound.', 409);
      if (this.usedMonth(permit.actorKind) + body.reservedCredits > policy.ceilingCredits) throw new AppError('MONTHLY_CEILING_EXCEEDED', 'This reservation exceeds the monthly credit ceiling.', 409);
      const value: CreditReservation = { schemaVersion: '1.0', id: randomUUID(), permitId: permit.id, projectId, versionId: permit.versionId, planHash: permit.planHash,
        actorKind: permit.actorKind, service: 'ELEVENLABS', unit: 'CREDITS', operationId: body.operationId, requestHash: body.requestHash,
        estimatedCredits: body.estimatedCredits, reservedCredits: body.reservedCredits, actualCredits: null, state: 'PREPARED', month: this.month(),
        createdAt: this.timestamp(), updatedAt: this.timestamp(), revision: 0, providerRequestId: null, receiptHash: null, retryOf: body.retryOf ?? null, overrun: false };
      this.store.db.prepare('INSERT INTO credit_reservations VALUES(?,?,?,?,?,?,?)').run(value.id, permit.id, projectId, permit.actorKind, body.operationId, body.requestHash, JSON.stringify(value));
      this.store.audit('CREDITS_RESERVED', { reservationId: value.id, permitId: permit.id, requestHash: body.requestHash, actorKind: permit.actorKind, reservedCredits: body.reservedCredits });
      return value;
    })();
  }
  private update(value: CreditReservation, patch: Partial<CreditReservation>) {
    const result = { ...value, ...patch, revision: value.revision + 1, updatedAt: this.timestamp() };
    this.store.db.prepare('UPDATE credit_reservations SET json=? WHERE id=?').run(JSON.stringify(result), result.id);
    this.store.audit('CREDIT_RESERVATION_STATE', { reservationId: result.id, state: result.state, actualCredits: result.actualCredits, overrun: result.overrun });
    return result;
  }
  /** Trusted provider boundary: persist SENT before making one network attempt. */
  markSent(id: string, expectedRevision: number): CreditReservation {
    return approvalTransaction(this.store,() => {
      const value = this.reservation(id);
      if (value.state !== 'PREPARED') throw new AppError('REQUEST_ALREADY_SENT', 'Only an unsent prepared request may cross the provider boundary. Do not retry it.', 409);
      if (value.revision !== expectedRevision) throw new AppError('STALE_RESERVATION', 'The credit reservation changed before send.', 409);
      this.validatePermit(this.permit(value.projectId, value.permitId));
      if (value.month !== this.month()) throw new AppError('RESERVATION_MONTH_CHANGED', 'The unsent reservation crossed a UTC month boundary. Cancel it and explicitly prepare again.', 409);
      if (this.reservations(value.actorKind).some(item => item.overrun)) throw new AppError('CREDIT_OVERRUN_REQUIRES_REVIEW', 'Reported usage exceeded a bound. Sending is locked for accounting review.', 409);
      return this.update(value, { state: 'SENT' });
    })();
  }
  markUnknown(id: string): CreditReservation {
    return approvalTransaction(this.store,() => {
      const value = this.reservation(id);
      if (value.state === 'UNKNOWN') return value;
      if (value.state !== 'SENT') throw new AppError('INVALID_CREDIT_TRANSITION', 'Only a sent request can have uncertain provider usage.', 409);
      return this.update(value, { state: 'UNKNOWN', actualCredits: null });
    })();
  }
  failBeforeSend(id: string): CreditReservation {
    return approvalTransaction(this.store,() => {
      const value = this.reservation(id);
      if (value.state !== 'PREPARED') throw new AppError('CANNOT_RELEASE_SENT_CREDITS', 'Sent or uncertain requests require a provider usage receipt; their credits remain reserved.', 409);
      return this.update(value, { state: 'FAILED', actualCredits: 0 });
    })();
  }
  /** Trusted provider receipt only. Deliberately not exposed through an HTTP route. */
  settle(id: string, input: CreditReceipt): CreditReservation {
    const receipt = Receipt.parse(input);
    return approvalTransaction(this.store,() => {
      const value = this.reservation(id);
      if (value.state === 'SUCCEEDED' || value.state === 'FAILED') {
        if (value.state === receipt.outcome && value.actualCredits === receipt.actualCredits && value.providerRequestId === receipt.providerRequestId && value.receiptHash === receipt.receiptHash) return value;
        throw new AppError('RECEIPT_CONFLICT', 'A terminal usage record cannot be overwritten with a different receipt.', 409);
      }
      if (!['SENT', 'UNKNOWN'].includes(value.state)) throw new AppError('INVALID_CREDIT_TRANSITION', 'A request must cross the provider boundary before recording usage.', 409);
      const collision = this.reservations().find(item => item.id !== id && item.providerRequestId === receipt.providerRequestId);
      if (collision) throw new AppError('RECEIPT_ALREADY_USED', 'This provider request receipt is already bound to another reservation.', 409);
      // Keep the truth even if a provider exceeds the estimate. An overrun locks
      // subsequent preparation/sending rather than silently rewriting the cost.
      return this.update(value, { state: receipt.outcome, actualCredits: receipt.actualCredits, providerRequestId: receipt.providerRequestId, receiptHash: receipt.receiptHash, overrun: receipt.actualCredits > value.reservedCredits });
    })();
  }
  recoverInterrupted() {
    return approvalTransaction(this.store,() => this.reservations().filter(item => item.state === 'SENT').map(item => this.update(item, { state: 'UNKNOWN', actualCredits: null })))();
  }
}

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createProviderCircuitBreaker, shouldTripProviderCircuit } from '../src/shared/circuit-breaker-logic.ts';

describe('circuit-breaker-logic', () => {
  it('oeffnet den Circuit nach Erreichen der Fehlerschwelle und erholt sich nach Cooldown (half-open -> closed)', () => {
    let now = 1_000_000;
    const breaker = createProviderCircuitBreaker({
      failureThreshold: 3,
      cooldownMs: 60_000,
      nowFn: () => now,
    });

    assert.equal(breaker.canExecute('chocolatey').allowed, true);
    breaker.recordFailure('chocolatey', 'timeout 1');
    breaker.recordFailure('chocolatey', 'timeout 2');
    assert.equal(breaker.canExecute('chocolatey').allowed, true);

    const trip = breaker.recordFailure('chocolatey', 'timeout 3');
    assert.equal(trip.tripped, true);
    assert.equal(trip.state, 'open');

    // Waehrend Cooldown blockiert - andere Provider bleiben unberuehrt
    const blocked = breaker.canExecute('chocolatey');
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.state, 'open');
    assert.equal(blocked.retryAfterMs, 60_000);
    assert.equal(breaker.canExecute('winget').allowed, true);

    // Nach Cooldown -> half-open Probe erlaubt
    now += 61_000;
    const probe = breaker.canExecute('chocolatey');
    assert.equal(probe.allowed, true);
    assert.equal(probe.state, 'half-open');

    // Erfolg schliesst den Circuit wieder
    breaker.recordSuccess('chocolatey');
    const finalState = breaker.getState('chocolatey');
    assert.equal(finalState.state, 'closed');
    assert.equal(finalState.failures, 0);
    assert.equal(finalState.totalTrips, 1);
  });

  it('oeffnet den Circuit sofort wieder, wenn der half-open Probe-Versuch fehlschlaegt', () => {
    let now = 5_000;
    const breaker = createProviderCircuitBreaker({
      failureThreshold: 2,
      cooldownMs: 10_000,
      nowFn: () => now,
    });

    breaker.recordFailure('scoop', 'err 1');
    breaker.recordFailure('scoop', 'err 2');
    assert.equal(breaker.canExecute('scoop').allowed, false);

    now += 15_000;
    assert.equal(breaker.canExecute('scoop').state, 'half-open');

    const reTripped = breaker.recordFailure('scoop', 'still broken');
    assert.equal(reTripped.tripped, true);
    assert.equal(reTripped.state, 'open');
    assert.equal(breaker.canExecute('scoop').allowed, false);
  });

  it('unterscheidet zwischen echten Provider-Ausfaellen und normalen Abbruechen/NotFound', () => {
    assert.equal(shouldTripProviderCircuit({ canceled: true }), false);
    assert.equal(shouldTripProviderCircuit({ aborted: true }), false);
    assert.equal(shouldTripProviderCircuit(new Error('Operation aborted by user')), false);
    assert.equal(shouldTripProviderCircuit({ success: false, error: 'Paket nicht gefunden' }), false);
    assert.equal(shouldTripProviderCircuit({ success: false, timedOut: true }), true);
    assert.equal(shouldTripProviderCircuit({ success: false, error: 'JSON parse error' }), true);
    assert.equal(shouldTripProviderCircuit(new Error('ENOENT spawn failed')), true);
  });
});

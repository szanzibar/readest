// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

it('never starts PostHog or sends a request on a self-hosted build', async () => {
  vi.stubEnv('NEXT_PUBLIC_SELF_HOSTED', 'true');
  vi.stubEnv('NODE_ENV', 'production');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_KEY', 'phc_test');
  vi.stubEnv('NEXT_PUBLIC_POSTHOG_HOST', 'https://posthog.example.test');
  const fetchSpy = vi.spyOn(globalThis, 'fetch');
  const beaconSpy = vi.fn();
  Object.defineProperty(navigator, 'sendBeacon', { value: beaconSpy, configurable: true });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});

  const { default: posthog } = await import('posthog-js');
  const { initPostHog } = await import('@/context/PHContext');
  const { captureEvent } = await import('@/utils/telemetry');

  initPostHog();
  captureEvent('some_event');
  posthog.identify('user-1');
  posthog.captureException(new Error('boom'));
  await new Promise((r) => setTimeout(r, 50));

  expect(posthog.__loaded).toBe(false);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(beaconSpy).not.toHaveBeenCalled();
});

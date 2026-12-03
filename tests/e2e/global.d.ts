import type { AnubisApi } from '../../src/shared/api';

declare global {
  interface Window {
    anubis: AnubisApi;
  }
}
export {};

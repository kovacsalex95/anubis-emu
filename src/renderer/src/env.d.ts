/// <reference types="vite/client" />
import type { AnubisApi } from '../../shared/api';

declare global {
  interface Window {
    anubis: AnubisApi;
  }
}
export {};

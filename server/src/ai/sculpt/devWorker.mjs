// Register the TypeScript resolver inside the worker when running npm run dev.
import { tsImport } from 'tsx/esm/api';
await tsImport('./worker.ts', import.meta.url);

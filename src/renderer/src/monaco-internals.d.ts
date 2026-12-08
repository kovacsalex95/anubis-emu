/** Monaco internals the notes editor reaches (components/notes/monaco.ts); the package ships no types for them. */
declare module 'monaco-editor/editor/standalone/browser/standaloneServices' {
  export const StandaloneServices: { get(id: unknown): unknown };
}
declare module 'monaco-editor/editor/common/services/editorWorker' {
  export const IEditorWorkerService: unknown;
}

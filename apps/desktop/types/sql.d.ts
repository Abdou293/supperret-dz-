/** `import sql from './001_init.sql?raw'` — Vite inlines the file as a string. */
declare module '*.sql?raw' {
  const content: string;
  export default content;
}

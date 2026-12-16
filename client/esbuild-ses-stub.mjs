/**
 * esbuild plugin — replaces the `ses` package (Supabase lockdown)
 * with a no-op stub so Zone.js and async/await work normally.
 */
export default [
  {
    name: 'ses-stub',
    setup(build) {
      build.onResolve({ filter: /^ses$/ }, (args) => ({
        path: args.path,
        namespace: 'ses-stub',
      }));
      build.onLoad({ filter: /.*/, namespace: 'ses-stub' }, () => ({
        contents: `
          export function lockdown() {}
          export function harden(ref) { return ref; }
          export function repairIntrinsics() {}
          export function hardenIntrinsics() {}
          export const getCaveatForWarning = () => '';
        `,
        loader: 'js',
      }));
    },
  },
];

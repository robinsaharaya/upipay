import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: ['src/index.ts'],
    format: ['esm', 'cjs'],
    dts: { resolve: ['@upipay/qr'] },
    sourcemap: true,
    clean: true,
    splitting: false,
    treeshake: true,
    noExternal: ['@upipay/qr'],
    outDir: 'dist',
  },
  {
    entry: {
      'adapters/phonepe': 'src/adapters/phonepe.ts',
      'adapters/phonepe-v2': 'src/adapters/phonepe-v2.ts',
      'adapters/paytm': 'src/adapters/paytm.ts',
      'upi/qr': 'src/upi/qr.ts',
      'utils/index': 'src/utils/index.ts',
    },
    format: ['esm', 'cjs'],
    dts: { resolve: ['@upipay/qr'] },
    sourcemap: true,
    splitting: false,
    treeshake: true,
    noExternal: ['@upipay/qr'],
    outDir: 'dist',
  },
]);

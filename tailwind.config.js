import colors from 'tailwindcss/colors';

/**
 * LedgerFlow design tokens.
 * - Neutrals: one cool-neutral grey scale (`slate` is mapped to zinc so older
 *   templates share the same greys as new components).
 * - Action colour: ink (near-black). Coloured fills are reserved for data
 *   (money in/out, statuses), never for buttons.
 */
/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.js'],
  theme: {
    extend: {
      colors: {
        slate: colors.zinc,
        ink: { DEFAULT: '#18181b', soft: '#27272a' },
        canvas: '#f7f7f8'
      },
      fontFamily: {
        sans: ['Inter', 'ui-sans-serif', 'system-ui', 'sans-serif'],
        mono: ['"JetBrains Mono"', 'ui-monospace', 'SFMono-Regular', 'monospace']
      },
      fontSize: {
        '2xs': ['11px', '16px'],
        sm2: ['13px', '20px']
      },
      boxShadow: {
        card: '0 1px 2px 0 rgb(0 0 0 / 0.04), 0 0 0 1px rgb(0 0 0 / 0.02)',
        pop: '0 12px 32px -8px rgb(0 0 0 / 0.18), 0 2px 6px -2px rgb(0 0 0 / 0.08)'
      }
    }
  },
  plugins: []
};

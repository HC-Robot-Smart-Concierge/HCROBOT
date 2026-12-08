/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        // Luxury Hospitality: every stone-* class becomes ivory / champagne / charcoal.
        stone: {
          50: '#FCFAF4',
          100: '#F7F3EA',
          200: '#F2ECE1',
          300: '#E5DCCD',
          400: '#8A8173',
          500: '#5E574C',
          600: '#4E4A42',
          700: '#3F3C35',
          800: '#353832',
          900: '#252823',
          950: '#1B1D19',
        },
        aurora: {
          canvas: '#FAF6EB',
          sidebar: '#F7F3EA',
          surface: '#FFFFFF',
          card: '#FFFFFF',
          cardMuted: '#FCFAF4',
          border: '#E0D0B4',
          borderLight: '#E8DCC6',
          muted: '#6F675B',
          primary: '#252823',
          dark: '#252823',
          inverse: '#252823',
          textInverse: '#FAF6EB',
          red: {
            DEFAULT: '#DC2626',
            light: '#FEE2E2',
            gradient: '#F87171',
            dark: '#991B1B',
          },
          emerald: {
            DEFAULT: '#059669',
            light: '#D1FAE5',
          },
          sky: {
            DEFAULT: '#0284C7',
            light: '#E0F2FE',
          },
          amber: {
            DEFAULT: '#D97706',
            light: '#FEF3C7',
          },
        },
        palette: {
          cream: '#FAF6EB',
          stone: '#F2ECE1',
          silver: '#D3BF9C',
          slate: '#6F675B',
          charcoal: '#252823',
          ivory: '#FAF6EB',
          champagne: '#F2ECE1',
          gold: '#9E8055',
          goldDark: '#86693F',
          goldLight: '#F4EDE1',
        },
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'Segoe UI', 'Roboto', 'sans-serif'],
      },
      borderRadius: {
        '2xl': '1.25rem',
        '3xl': '1.75rem',
        '4xl': '2rem',
      },
      boxShadow: {
        'aurora': '0 2px 10px -2px rgba(0, 0, 0, 0.05), 0 1px 4px -1px rgba(0, 0, 0, 0.03)',
        'aurora-lg': '0 10px 25px -4px rgba(0, 0, 0, 0.07), 0 4px 10px -2px rgba(0, 0, 0, 0.03)',
        'aurora-glow': '0 0 20px rgba(220, 38, 38, 0.25)',
      }
    },
  },
  plugins: [],
};

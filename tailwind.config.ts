import type { Config } from "tailwindcss";

const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        navy: {
          950: "#07111F",
          900: "#0E1C33",
          800: "#16304F",
          700: "#1E4066",
        },
        brand: {
          50: "#F4F8FB",
          100: "#E7F0F7",
          600: "#1F5F99",
          700: "#184E7E",
          800: "#143F66",
        },
        ink: {
          900: "#172033",
          700: "#3D4A5C",
          500: "#5E6B7C",
          400: "#66758A",
        },
        line: "#E3E8EE",
        canvas: "#F4F6F8",
        ok: { bg: "#E7F5EE", fg: "#146C43" },
        warn: { bg: "#FBF3E4", fg: "#8A5A00" },
        bad: { bg: "#FDECEC", fg: "#A12622" },
        info: { bg: "#E8F1FA", fg: "#1D4E89" },
      },
      boxShadow: {
        sheet: "0 1px 2px rgba(16, 24, 40, 0.06)",
      },
    },
  },
  plugins: [],
};

export default config;

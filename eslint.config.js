// Flat config (ESLint 8.57 picks this file up on its own). Deliberately
// small: typescript-eslint's recommended rules plus prettier to switch off
// anything formatting-related. Type-aware rules are left out so `pnpm lint`
// stays fast and needs no tsconfig project wiring.
const tsParser = require("@typescript-eslint/parser");
const tsPlugin = require("@typescript-eslint/eslint-plugin");
const prettier = require("eslint-config-prettier");

module.exports = [
  {
    ignores: ["dist/**", "coverage/**", "node_modules/**", "prisma/**"],
  },
  {
    files: ["**/*.ts"],
    languageOptions: {
      parser: tsParser,
      parserOptions: { ecmaVersion: 2022, sourceType: "module" },
    },
    plugins: { "@typescript-eslint": tsPlugin },
    rules: {
      ...tsPlugin.configs["eslint-recommended"].overrides[0].rules,
      ...tsPlugin.configs.recommended.rules,
      // The codebase marks intentionally unused parameters with a leading
      // underscore (Nest pipe signatures, stubs, destructured omissions).
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
        },
      ],
    },
  },
  prettier,
];

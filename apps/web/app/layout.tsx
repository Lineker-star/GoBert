// The real layout (html, body, fonts, providers) is app/[locale]/layout.tsx. This pass-through
// root layout only exists so that app/not-found.tsx can answer URLs outside a locale.
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return children;
}

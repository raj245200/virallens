import type { ReactNode } from "react";
import "./styles.css";

export const metadata = { title: "ViralLens | Document Q&A", description: "Ask questions about your PDFs." };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en"><body>{children}</body></html>;
}

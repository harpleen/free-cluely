import react from "@vitejs/plugin-react"
import { defineConfig, type Plugin } from "vite"

// In a built app the page may load only its own files: no remote scripts,
// styles, fonts or network requests of any kind. (All model traffic goes
// through the main process, not the page.) The development server needs
// inline scripts and a websocket for live reload, so the policy is added
// at build time only.
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'"

function contentSecurityPolicy(): Plugin {
  return {
    name: "content-security-policy",
    apply: "build",
    transformIndexHtml: (html) =>
      html.replace("<!--CSP-->", `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`)
  }
}

export default defineConfig({
  // Relative paths, so the built page works when opened from a file.
  base: "./",
  plugins: [react(), contentSecurityPolicy()],
  server: {
    host: "127.0.0.1",
    strictPort: true
  }
})

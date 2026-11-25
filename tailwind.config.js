module.exports = {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: {
        // The Mac's own font. Nothing is downloaded.
        sans: ["system-ui", "-apple-system", "sans-serif"]
      }
    }
  },
  plugins: []
}

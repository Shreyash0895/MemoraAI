import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = { "/api": { target: "http://localhost:4000", changeOrigin: true } };

export default defineConfig({
  plugins: [react()],
  // host: true lets a phone or tablet on the same Wi-Fi open the patient screen (http://<your-computer-ip>:5173/companion).
  // strictPort: true makes Vite stop with an error if 5173 is already in use, instead of quietly using another port.
  server: { port: 5173, strictPort: true, open: true, host: true, proxy: api },
  preview: { port: 5173, strictPort: true, host: true, proxy: api },
});

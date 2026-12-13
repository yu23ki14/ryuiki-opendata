/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** MapTiler API key for the base map. Required for a deploy build; otherwise falls back to OSM tiles. */
  readonly VITE_MAPTILER_KEY?: string;
}

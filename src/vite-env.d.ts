/// <reference types="vite/client" />

declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  export interface LibheifImageHandle {
    get_width(): number;
    get_height(): number;
    display(
      imageData: ImageData,
      callback: (displayData: ImageData | null) => void,
    ): void;
    free?(): void;
  }

  export interface LibheifModule {
    HeifDecoder: new () => {
      decode(buffer: Uint8Array): LibheifImageHandle[];
    };
  }

  const initLibheif: () => LibheifModule;
  export default initLibheif;
}

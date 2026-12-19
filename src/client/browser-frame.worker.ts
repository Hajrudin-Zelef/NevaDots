import { decodeFrameText } from './browser-frames';

/** Worker de décodage des images de l'écran navigateur (JSON + base64 + JPEG). */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<string>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = (event) => {
  decodeFrameText(event.data).then(
    (frame) =>
      frame
        ? scope.postMessage(frame, [frame.bitmap])
        : scope.postMessage(null),
    () => scope.postMessage(null),
  );
};

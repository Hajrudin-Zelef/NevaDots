import { decodeFrameData } from './browser-frames';

/** Worker de décodage des images de l'écran navigateur (trame binaire ou JSON legacy). */
const scope = self as unknown as {
  onmessage: ((event: MessageEvent<string | ArrayBuffer>) => void) | null;
  postMessage(message: unknown, transfer?: Transferable[]): void;
};

scope.onmessage = (event) => {
  decodeFrameData(event.data).then(
    (frame) =>
      frame
        ? scope.postMessage(frame, [frame.bitmap])
        : scope.postMessage(null),
    () => scope.postMessage(null),
  );
};

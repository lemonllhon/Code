export interface ZoomCropRegion {
  originX: number;
  originY: number;
  width: number;
  height: number;
  screenWidth: number;
  screenHeight: number;
  zoomFactor: number;
  outputWidth: number;
  outputHeight: number;
}

export declare function computeZoomCropRegion(params: {
  screenWidth: number;
  screenHeight: number;
  focusX: number;
  focusY: number;
  zoomFactor?: number;
  cropWidth?: number;
  cropHeight?: number;
}): ZoomCropRegion;

export declare function mapCropCoordToScreen(
  crop: ZoomCropRegion,
  cropX: number,
  cropY: number,
): { x: number; y: number };

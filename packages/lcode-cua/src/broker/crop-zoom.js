// 阶段 3 窄目标局部放大裁切几何与坐标反投影工具（借鉴 SayHand crops.rs 思路）。
// 零外部依赖，确保 4K / 高分屏与自绘控件下的局部坐标与全屏物理/逻辑坐标精确互转。

export function computeZoomCropRegion(params) {
  const screenWidth = Math.max(1, Math.round(Number(params?.screenWidth ?? 1920)));
  const screenHeight = Math.max(1, Math.round(Number(params?.screenHeight ?? 1080)));
  const focusX = Math.max(0, Math.min(screenWidth - 1, Math.round(Number(params?.focusX ?? 0))));
  const focusY = Math.max(0, Math.min(screenHeight - 1, Math.round(Number(params?.focusY ?? 0))));
  const zoomFactor = Math.max(1.5, Math.min(6, Number(params?.zoomFactor ?? 3)));
  const cropWidth = Math.max(
    64,
    Math.min(
      screenWidth,
      Math.round(Number(params?.cropWidth ?? Math.round(screenWidth / zoomFactor))),
    ),
  );
  const cropHeight = Math.max(
    64,
    Math.min(
      screenHeight,
      Math.round(Number(params?.cropHeight ?? Math.round(screenHeight / zoomFactor))),
    ),
  );
  const originX = Math.max(
    0,
    Math.min(screenWidth - cropWidth, Math.round(focusX - cropWidth / 2)),
  );
  const originY = Math.max(
    0,
    Math.min(screenHeight - cropHeight, Math.round(focusY - cropHeight / 2)),
  );
  return {
    originX,
    originY,
    width: cropWidth,
    height: cropHeight,
    screenWidth,
    screenHeight,
    zoomFactor,
    outputWidth: Math.round(cropWidth * zoomFactor),
    outputHeight: Math.round(cropHeight * zoomFactor),
  };
}

/** 将放大图中的像素坐标 (cropX, cropY) 精确反投影回原始屏幕坐标 (screenX, screenY)。 */
export function mapCropCoordToScreen(crop, cropX, cropY) {
  const outputW = Math.max(1, Number(crop.outputWidth ?? crop.width * (crop.zoomFactor ?? 1)));
  const outputH = Math.max(1, Number(crop.outputHeight ?? crop.height * (crop.zoomFactor ?? 1)));
  const nx = Math.max(0, Math.min(1, Number(cropX) / outputW));
  const ny = Math.max(0, Math.min(1, Number(cropY) / outputH));
  return {
    x: Math.round(crop.originX + nx * crop.width),
    y: Math.round(crop.originY + ny * crop.height),
  };
}

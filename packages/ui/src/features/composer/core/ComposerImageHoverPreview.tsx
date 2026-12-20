/** 鼠标悬停图片缩略图时的放大预览内容：展示大图与文件名。 */
export function ComposerImageHoverPreview({ src, filename }: { src: string; filename: string }) {
  return (
    <div className="flex max-w-72 flex-col gap-1.5">
      <div className="overflow-hidden rounded-md border border-border/70 bg-background">
        <img src={src} alt={filename} className="max-h-56 w-full max-w-72 object-contain" />
      </div>
      <div className="truncate text-ui-xs font-medium text-foreground" title={filename}>
        {filename}
      </div>
    </div>
  );
}

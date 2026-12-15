import type { ReactNode } from "react";

/** 配对阶段不静态依赖完整 `@lcode/ui/styles.css`，用轻量样式与主题变量实现首屏秒开。 */
export function PairingActionButton({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button type="button" className="lcode-pairing-btn" onClick={onClick}>
      {children}
    </button>
  );
}

export function PairingShell({ children, phase }: { children: ReactNode; phase?: string }) {
  return (
    <div className="lcode-pairing-shell" data-lcode-pairing-phase={phase}>
      <div className="lcode-pairing-wrap">
        <section className="lcode-pairing-card">{children}</section>
      </div>
    </div>
  );
}

import React from 'react';
import { cn } from '../utils';

export interface BrandLogoProps extends React.SVGProps<SVGSVGElement> {
  /** 'icon' 带深色圆角底板; 'mark' 透明单色符号(跟随 currentColor) */
  variant?: 'icon' | 'mark';
  /** 开启微弱的游标异步呼吸闪烁效果(遵守 prefers-reduced-motion) */
  animated?: boolean;
}

/**
 * Axis 品牌 Logo (异步闪烁短游标 A)。
 * - icon: 深空圆角底板 + 黑白灰层次, 适合登录页、侧边栏品牌位、启动页
 * - mark: 纯透明单色符号, 适合小尺寸按钮、水印、单色场景
 */
export function BrandLogo({
  variant = 'icon',
  animated = false,
  className,
  ...props
}: BrandLogoProps) {
  const isIcon = variant === 'icon';
  const wFill = isIcon ? 'var(--brand-logo-primary)' : 'currentColor';
  const sFill = isIcon ? 'var(--brand-logo-secondary)' : 'currentColor';
  const gFill = isIcon ? 'var(--brand-logo-muted)' : 'currentColor';
  const dFill = isIcon ? 'var(--brand-logo-dim)' : 'currentColor';

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 128 128"
      fill="none"
      aria-hidden="true"
      className={cn('shrink-0', className)}
      {...props}
    >
      {isIcon && <rect width="128" height="128" rx="30" fill="var(--brand-logo-background)" />}
      {/* A 右腿上下段 */}
      <path fill={gFill} fillOpacity={isIcon ? undefined : 0.45} d="M 71 26 L 82.44 56.5 L 68.44 56.5 L 64 44.67 Z" />
      <path fill={gFill} fillOpacity={isIcon ? undefined : 0.45} d="M 78.75 84 L 92.75 84 L 99.5 102 L 85.5 102 Z" />
      {/* A 左腿主轴 */}
      <path fill={wFill} d="M 57 26 L 71 26 L 42.5 102 L 28.5 102 Z" />
      {/* 上轨 + 暗相位短游标 */}
      <path fill={gFill} fillOpacity={isIcon ? undefined : 0.45} d="M 62.56 60.5 L 77.2 60.5 L 78.6 64.3 L 61.14 64.3 Z" />
      <path
        fill={dFill}
        fillOpacity={isIcon ? undefined : 0.32}
        className={animated ? 'motion-safe:animate-pulse' : undefined}
        style={animated ? { animationDelay: '0.4s', animationDuration: '2.4s' } : undefined}
        d="M 80.1 62.3 L 85.1 62.3 L 85.85 64.3 L 80.85 64.3 Z"
      />
      {/* 中轨 + 高亮纯白短游标 */}
      <path fill={wFill} d="M 59.64 68.3 L 84.0 68.3 L 85.4 72.1 L 58.21 72.1 Z" />
      <path
        fill={wFill}
        className={animated ? 'motion-safe:animate-pulse' : undefined}
        style={animated ? { animationDuration: '2.4s' } : undefined}
        d="M 87.2 70.1 L 92.7 70.1 L 93.45 72.1 L 87.95 72.1 Z"
      />
      {/* 下轨 + 亮银短游标 */}
      <path fill={gFill} fillOpacity={isIcon ? undefined : 0.45} d="M 56.71 76.1 L 84.5 76.1 L 85.9 79.9 L 55.29 79.9 Z" />
      <path
        fill={sFill}
        fillOpacity={isIcon ? undefined : 0.72}
        className={animated ? 'motion-safe:animate-pulse' : undefined}
        style={animated ? { animationDelay: '0.8s', animationDuration: '2.4s' } : undefined}
        d="M 87.7 77.9 L 92.7 77.9 L 93.45 79.9 L 88.45 79.9 Z"
      />
    </svg>
  );
}

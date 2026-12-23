import React, { useMemo } from 'react';
import { qrSquares } from '../lib/qr';

/** The empty edge a scanner needs around the code, in squares. */
export const QR_EDGE = 4;

/** Always dark on white with its white edge, in the dark look too: scanners need the contrast. */
export const QrCode: React.FC<{ text: string; label: string; className?: string }> = ({ text, label, className = '' }) => {
  const { size, path } = useMemo(() => {
    const rows = qrSquares(text);
    let drawn = '';
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x += 1) {
        if (!row[x]) continue;
        let end = x + 1;
        while (row[end]) end += 1;
        drawn += `M${x + QR_EDGE} ${y + QR_EDGE}h${end - x}v1h${x - end}z`;
        x = end;
      }
    });
    return { size: rows.length + QR_EDGE * 2, path: drawn };
  }, [text]);

  return (
    <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges" className={className}>
      <rect width={size} height={size} fill="#ffffff" />
      <path d={path} fill="#10282a" />
    </svg>
  );
};

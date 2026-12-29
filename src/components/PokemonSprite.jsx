import React, { useEffect, useRef } from "react";
import { drawPokemon } from "../game/sprites.js";

export default function PokemonSprite({ starter = "bulbasaur", scale = 2, className = "", title }) {
  const canvasRef = useRef(null);
  const px = 16 * scale;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, px, px);
    ctx.imageSmoothingEnabled = false;
    drawPokemon(ctx, 0, 0, starter || "bulbasaur", scale);
  }, [starter, scale, px]);

  return (
    <canvas
      ref={canvasRef}
      width={px}
      height={px}
      className={className}
      title={title || starter}
      style={{
        width: px,
        height: px,
        imageRendering: "pixelated",
        flexShrink: 0,
        display: "inline-block",
      }}
    />
  );
}

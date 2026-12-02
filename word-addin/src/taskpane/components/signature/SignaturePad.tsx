import * as React from "react";

interface Props {
  /** Couleur du trait (celle du signataire). */
  hex: string;
  /** Renvoie l'image PNG de la signature (data URL). */
  onConfirm: (dataUrl: string) => void;
  onCancel?: () => void;
}

type Mode = "draw" | "type";

/** Taille de l'image produite (mêmes proportions qu'une zone de signature). */
const WIDTH = 600;
const HEIGHT = 200;
const TYPED_FONT = "'Segoe Script', 'Brush Script MT', 'Lucida Handwriting', cursive";

/**
 * Saisie de la signature, comme la modale de la plateforme : tracée à la main
 * (souris, doigt ou stylet) ou tapée puis rendue en écriture manuscrite.
 */
const SignaturePad: React.FC<Props> = ({ hex, onConfirm, onCancel }) => {
  const [mode, setMode] = React.useState<Mode>("draw");
  const [typed, setTyped] = React.useState("");
  const [hasInk, setHasInk] = React.useState(false);
  const canvasRef = React.useRef<HTMLCanvasElement>(null);
  const drawing = React.useRef(false);

  const context = (): CanvasRenderingContext2D | null => (canvasRef.current ? canvasRef.current.getContext("2d") : null);

  const clear = () => {
    const ctx = context();
    if (ctx) ctx.clearRect(0, 0, WIDTH, HEIGHT);
    setHasInk(false);
  };

  // Aperçu de la signature tapée.
  React.useEffect(() => {
    if (mode !== "type") return;
    const ctx = context();
    if (!ctx) return;
    ctx.clearRect(0, 0, WIDTH, HEIGHT);
    const text = typed.trim();
    if (!text) return;
    let size = 96;
    ctx.fillStyle = hex;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    do {
      ctx.font = `${size}px ${TYPED_FONT}`;
      size -= 4;
    } while (ctx.measureText(text).width > WIDTH - 40 && size > 24);
    ctx.fillText(text, WIDTH / 2, HEIGHT / 2);
  }, [mode, typed, hex]);

  const point = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return { x: ((e.clientX - rect.left) / rect.width) * WIDTH, y: ((e.clientY - rect.top) / rect.height) * HEIGHT };
  };

  const down = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (mode !== "draw") return;
    const ctx = context();
    if (!ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drawing.current = true;
    const p = point(e);
    ctx.strokeStyle = hex;
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  };

  const move = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current) return;
    const ctx = context();
    if (!ctx) return;
    const p = point(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    setHasInk(true);
  };

  const up = () => {
    drawing.current = false;
  };

  const ready = mode === "draw" ? hasInk : typed.trim().length > 0;

  return (
    <div className="lj-sign-pad">
      <div className="lj-tabs">
        <button
          type="button"
          className={`lj-tab ${mode === "draw" ? "active" : ""}`}
          onClick={() => {
            setMode("draw");
            clear();
          }}
        >
          Dessiner
        </button>
        <button
          type="button"
          className={`lj-tab ${mode === "type" ? "active" : ""}`}
          onClick={() => {
            setMode("type");
            setHasInk(false);
          }}
        >
          Saisir
        </button>
      </div>
      {mode === "type" && (
        <input
          className="lj-input"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          placeholder="Votre nom"
          aria-label="Votre nom"
          autoFocus
        />
      )}
      <canvas
        ref={canvasRef}
        width={WIDTH}
        height={HEIGHT}
        className={`lj-sign-canvas ${mode === "draw" ? "draw" : ""}`}
        aria-label="Zone de signature"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      />
      <div className="lj-gen-nav">
        <span>
          {onCancel && (
            <button type="button" className="lj-logout" onClick={onCancel}>
              ‹ Retour
            </button>
          )}
          {mode === "draw" && hasInk && (
            <button type="button" className="lj-logout" onClick={clear}>
              Effacer
            </button>
          )}
        </span>
        <button
          type="button"
          className="lj-btn small"
          disabled={!ready}
          onClick={() => canvasRef.current && onConfirm(canvasRef.current.toDataURL("image/png"))}
        >
          Valider ma signature
        </button>
      </div>
    </div>
  );
};

export default SignaturePad;

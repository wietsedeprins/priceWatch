import Link from "next/link";

export default function NotFound() {
  return (
    <main className="container">
      <h1>Niet gevonden</h1>
      <p className="muted">Deze pagina of dit product bestaat niet (of is niet van jou).</p>
      <p>
        <Link href="/">Terug naar het overzicht</Link>
      </p>
    </main>
  );
}

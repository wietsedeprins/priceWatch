import { Suspense } from "react";
import { LoginForm } from "@/components/LoginForm";

export const metadata = { title: "Aanmelden - PriceWatch" };

export default function LoginPage() {
  return (
    <main className="container">
      <h1>Aanmelden</h1>
      <section className="card">
        <Suspense>
          <LoginForm />
        </Suspense>
      </section>
    </main>
  );
}

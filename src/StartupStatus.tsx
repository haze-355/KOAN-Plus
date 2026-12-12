export function StartupStatus({ message }: { message: string }) {
  return <main className="startup" role="status">
    <strong>KOAN <b>Plus</b></strong>
    <span>{message}</span>
  </main>;
}

export function money(amount) {
  return `₹${Math.round(amount).toLocaleString("en-IN")}`;
}



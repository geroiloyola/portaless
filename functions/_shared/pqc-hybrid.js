// Re-export del nucleo PQC del Core (v0.9.0) para functions/ (L5) y scripts/.
// Las paginas estaticas de src/ NUNCA importan este modulo: la cripto
// poscuantica (@noble/post-quantum) vive solo en el runtime del nodo.
export * from "@portaless/pqc-crypto";

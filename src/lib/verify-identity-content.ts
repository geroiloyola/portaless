/**
 * Human-readable copy for the «Cómo comprobarlo» / «How to verify» static page.
 *
 * Pure module (0 dependencies, 0 node:* imports, 0 browser JS).
 * Supports all 4 Portaless languages (`es`, `en`, `zh`, `pt`) with strict
 * cryptographic honesty: never claims factual truth, AI detection, or content
 * integrity from a domain identity alone.
 */
import type { SiteIdentityLang } from "./site-identity-badge";

export interface VerifyStateExplainer {
  state: "published" | "verified" | "revoked";
  tag: string;
  heading: string;
  body: string;
}

export interface VerifyIdentityCopy {
  lang: SiteIdentityLang;
  pageTitle: string;
  metaDescription: string;
  eyebrow: string;
  heading: string;
  intro: string;
  whatItMeansHeading: string;
  whatItMeansBody: string;
  whatItDoesNotHeading: string;
  whatItDoesNotItems: readonly string[];
  howToVerifyHeading: string;
  howToVerifyIntro: string;
  steps: readonly { title: string; body: string; command?: string }[];
  statesHeading: string;
  statesIntro: string;
  states: readonly VerifyStateExplainer[];
  staticDateHeading: string;
  staticDateBody: string;
  technicalHeading: string;
  technicalBody: string;
  didDocumentLabel: string;
  backHomeLabel: string;
}

const COPY: Record<SiteIdentityLang, VerifyIdentityCopy> = {
  es: {
    lang: "es",
    pageTitle: "Cómo comprobar la identidad de este sitio — Portaless",
    metaDescription:
      "Explicación clara de qué significa que un dominio publique una identidad criptográfica did:apw, qué no garantiza y cómo comprobarla de forma independiente.",
    eyebrow: "Identidad del dominio",
    heading: "Cómo comprobar la identidad de este sitio",
    intro:
      "Un sitio puede publicar una identidad criptográfica (did:apw) para demostrar qué dominio publicó una clave pública. Esta página explica qué significa, cuáles son sus límites y cómo puedes comprobarlo sin confiar ciegamente en ningún botón.",
    whatItMeansHeading: "Qué significa que un dominio publique una identidad",
    whatItMeansBody:
      "Publicar un identificador did:apw vincula un dominio web con una clave pública declarada por quien controla los registros DNS de ese dominio. Sirve para saber si un documento técnico proviene realmente del dominio que afirma publicarlo.",
    whatItDoesNotHeading: "Qué NO garantiza esta insignia",
    whatItDoesNotItems: [
      "No verifica la veracidad, exactitud ni imparcialidad del texto publicado.",
      "No detecta si un artículo fue escrito por una persona o con ayuda de inteligencia artificial.",
      "No prueba por sí sola que el contenido no haya sido editado después de publicarse ni sustituye una auditoría independiente.",
      "El botón técnico de verificación de código APWC solo comprueba el formato/checksum del identificador, no autentica la identidad del dominio.",
    ],
    howToVerifyHeading: "Cómo comprobarlo de forma independiente",
    howToVerifyIntro:
      "La raíz de confianza está en el DNS del propio dominio, no en lo que dibuje una página web. Puedes comprobar la coincidencia en tres pasos:",
    steps: [
      {
        title: "1. Consulta el registro DNS del dominio",
        body: "Busca el registro TXT publicado en _apw.<dominio>. Ese registro contiene el manifiesto APW del dominio y la huella criptográfica de su clave pública (campo k, RFC 7638).",
        command: "dig +short TXT _apw.<dominio>",
      },
      {
        title: "2. Inspecciona el documento DID público",
        body: "Descarga /.well-known/did.json desde el mismo dominio y revisa que el campo id coincida con did:apw:<dominio>, que no incluya revoked: true y que la clave pública (verificationMethod[0].publicKeyJwk) coincida con la huella k del DNS.",
      },
      {
        title: "3. Comprueba el estado de revocación",
        body: "Si el documento DID declara revoked: true, o si el DNS no responde o la huella no coincide, considera la identidad como no verificada o revocada: nunca debe interpretarse como una marca positiva.",
      },
    ],
    statesHeading: "Cómo interpretar los estados del aviso",
    statesIntro:
      "El aviso opcional de identidad nunca inventa una verificación. Muestra solo uno de estos estados (o permanece oculto si no hay identidad publicada):",
    states: [
      {
        state: "verified",
        tag: "Comprobada con fecha",
        heading: "Identidad del dominio comprobada el {fecha}",
        body: "En la fecha indicada se comprobó que el registro DNS _apw y la clave publicada en did.json coincidían y no estaban revocados.",
      },
      {
        state: "published",
        tag: "Solo declarada",
        heading: "Este sitio publica una identidad",
        body: "El archivo /.well-known/did.json está publicado, pero la comprobación DNS _apw no se ejecutó o no pudo confirmarse en este build. Es una declaración del sitio, no una verificación.",
      },
      {
        state: "revoked",
        tag: "Revocada",
        heading: "Identidad revocada",
        body: "El documento DID declara revoked: true. La clave anterior dejó de ser válida y nunca se muestra una marca positiva de confianza.",
      },
    ],
    staticDateHeading: "Por qué los sitios estáticos muestran una fecha",
    staticDateBody:
      "Cuando un sitio se publica como HTML estático, la comprobación DNS ocurre al construir el sitio. Como los registros DNS y las claves pueden cambiar o revocarse después, la fecha indica cuándo se realizó la última comprobación y por qué conviene reverificar de forma independiente cuando importe.",
    technicalHeading: "Referencia técnica (opcional)",
    technicalBody:
      "Si deseas inspeccionar directamente el documento técnico en formato JSON publicado por este sitio, puedes abrirlo aquí:",
    didDocumentLabel: "Ver documento DID técnico (/.well-known/did.json)",
    backHomeLabel: "Volver al inicio",
  },
  en: {
    lang: "en",
    pageTitle: "How to verify this site’s identity — Portaless",
    metaDescription:
      "Plain-language guide to what a did:apw domain identity means, what it does not guarantee, and how to verify it independently via DNS.",
    eyebrow: "Domain identity",
    heading: "How to verify this site’s identity",
    intro:
      "A website can publish a cryptographic identity (did:apw) to link its domain name to a public key. This page explains what that proves, what it does not guarantee, and how you can verify it yourself without trusting any badge at face value.",
    whatItMeansHeading: "What a published domain identity means",
    whatItMeansBody:
      "Publishing a did:apw identifier connects a web domain to a public key declared by whoever controls that domain’s DNS records. It helps confirm whether technical metadata comes from the domain that claims to publish it.",
    whatItDoesNotHeading: "What this badge does NOT guarantee",
    whatItDoesNotItems: [
      "It does not verify whether an article is factually accurate, complete, or unbiased.",
      "It does not detect whether text was written by a human or with AI assistance.",
      "It does not prove content integrity on its own or replace independent review.",
      "The technical APWC checksum button only checks the identifier’s syntax/checksum; it never proves domain identity.",
    ],
    howToVerifyHeading: "How to verify it independently",
    howToVerifyIntro:
      "The root of trust lives in the domain’s DNS, not in what a webpage draws. You can verify the binding yourself in three steps:",
    steps: [
      {
        title: "1. Query the domain’s DNS TXT record",
        body: "Inspect the TXT record published at _apw.<domain>. It contains the domain’s APW manifest and the RFC 7638 thumbprint of its public key (field k).",
        command: "dig +short TXT _apw.<domain>",
      },
      {
        title: "2. Inspect the public DID document",
        body: "Fetch /.well-known/did.json from the same domain and confirm that id matches did:apw:<domain>, that revoked: true is not set, and that the public key (verificationMethod[0].publicKeyJwk) hashes to the DNS k thumbprint.",
      },
      {
        title: "3. Check revocation and failures",
        body: "If the DID document declares revoked: true, or if DNS fails or the key thumbprint does not match, treat the identity as unverified or revoked—never as a positive trust mark.",
      },
    ],
    statesHeading: "How to read the identity states",
    statesIntro:
      "The optional identity notice never fabricates a verification. It shows only one of these states (or stays hidden when no identity is published):",
    states: [
      {
        state: "verified",
        tag: "Checked on date",
        heading: "Domain identity verified on {date}",
        body: "On the listed date, the _apw DNS record and the public key in did.json matched and were not revoked.",
      },
      {
        state: "published",
        tag: "Declared only",
        heading: "This site publishes an identity",
        body: "A /.well-known/did.json file is present, but _apw DNS resolution was not checked or could not be confirmed in this build. This is a site declaration, not a verification.",
      },
      {
        state: "revoked",
        tag: "Revoked",
        heading: "Identity revoked",
        body: "The site’s DID document declares revoked: true. The previous key is no longer valid and no positive trust mark is ever shown.",
      },
    ],
    staticDateHeading: "Why static builds show a verification date",
    staticDateBody:
      "On static sites, DNS verification runs at build time. Because DNS records or keys can change or be revoked later, the date tells you when the check last succeeded and why independent re-verification matters.",
    technicalHeading: "Technical reference (optional)",
    technicalBody:
      "If you want to inspect the raw technical JSON document published by this site directly, you can open it here:",
    didDocumentLabel: "Open technical DID document (/.well-known/did.json)",
    backHomeLabel: "Back to home",
  },
  zh: {
    lang: "zh",
    pageTitle: "如何验证本站身份 — Portaless",
    metaDescription:
      "以通俗语言说明域名发布 did:apw 加密身份的含义、不保证的内容以及如何通过 DNS 独立验证。",
    eyebrow: "域名身份",
    heading: "如何验证本站身份",
    intro:
      "网站可以发布加密身份（did:apw），将域名与公钥绑定。本页说明它的真实含义、边界以及如何在不盲信徽章的情况下独立核验。",
    whatItMeansHeading: "域名发布身份代表什么",
    whatItMeansBody:
      "发布 did:apw 标识符意味着控制该域名 DNS 记录的主体声明了对应的公钥，用于确认技术元数据是否出自该域名。",
    whatItDoesNotHeading: "此标识不保证的内容",
    whatItDoesNotItems: [
      "不验证文章内容的真实性、准确性或客观性。",
      "不检测文本由人类撰写还是由人工智能辅助生成。",
      "单独存在时不能证明正文未被修改，也不能替代独立核查。",
      "APWC 校验按钮仅检查标识符校验和，不代表域名身份已验证。",
    ],
    howToVerifyHeading: "如何独立验证",
    howToVerifyIntro: "信任根位于域名的 DNS 记录，而非网页自身展示的文字：",
    steps: [
      {
        title: "1. 查询域名的 DNS TXT 记录",
        body: "查询 _apw.<domain> 的 TXT 记录，读取 APW 清单中的公钥指纹字段 k（RFC 7638）。",
        command: "dig +short TXT _apw.<domain>",
      },
      {
        title: "2. 核对公开的 DID 文档",
        body: "从同一域名获取 /.well-known/did.json，确认 id 为 did:apw:<domain>、未声明 revoked: true，且公钥指纹与 DNS 中的 k 一致。",
      },
      {
        title: "3. 检查撤销或失败状态",
        body: "若文档声明 revoked: true，或 DNS 查询失败、密钥不匹配，则不得将其视为正面信任标记。",
      },
    ],
    statesHeading: "如何理解状态说明",
    statesIntro: "可选身份提示绝不伪造验证结果，仅展示以下状态之一：",
    states: [
      {
        state: "verified",
        tag: "已按日期验证",
        heading: "域名身份已于 {date} 验证",
        body: "在所示日期，DNS _apw 记录与 did.json 中的公钥匹配且未撤销。",
      },
      {
        state: "published",
        tag: "仅站点声明",
        heading: "本站发布了一个身份",
        body: "站点存在 /.well-known/did.json，但本次构建尚未完成或未能确认 DNS _apw 解析：这只是站点声明，而非验证。",
      },
      {
        state: "revoked",
        tag: "已撤销",
        heading: "身份已撤销",
        body: "DID 文档声明 revoked: true，不展示任何正面信任标记。",
      },
    ],
    staticDateHeading: "为什么静态构建会显示检查日期",
    staticDateBody:
      "静态站点的 DNS 检查发生在构建阶段。由于 DNS 与密钥后续可能变更或撤销，日期用于标明上次检查时间。",
    technicalHeading: "技术参考（可选）",
    technicalBody: "如需直接查看本站发布的原始 JSON 文档，可访问下方技术链接：",
    didDocumentLabel: "查看技术 DID 文档 (/.well-known/did.json)",
    backHomeLabel: "返回首页",
  },
  pt: {
    lang: "pt",
    pageTitle: "Como verificar a identidade deste site — Portaless",
    metaDescription:
      "Guia em linguagem simples sobre o que significa uma identidade did:apw, o que ela não garante e como verificá-la via DNS.",
    eyebrow: "Identidade do domínio",
    heading: "Como verificar a identidade deste site",
    intro:
      "Um site pode publicar uma identidade criptográfica (did:apw) para vincular seu domínio a uma chave pública. Esta página explica o que isso comprova, seus limites e como verificar de forma independente.",
    whatItMeansHeading: "O que significa um domínio publicar uma identidade",
    whatItMeansBody:
      "Publicar um identificador did:apw liga um domínio da web a uma chave pública declarada por quem controla os registros DNS desse domínio.",
    whatItDoesNotHeading: "O que este aviso NÃO garante",
    whatItDoesNotItems: [
      "Não verifica a veracidade, exatidão ou imparcialidade do texto publicado.",
      "Não detecta se o texto foi escrito por uma pessoa ou com ajuda de IA.",
      "Não comprova sozinho a integridade do conteúdo nem substitui revisão independente.",
      "O botão técnico de checksum APWC verifica apenas a sintaxe do código, não a identidade do domínio.",
    ],
    howToVerifyHeading: "Como verificar de forma independente",
    howToVerifyIntro:
      "A raiz de confiança está no DNS do domínio, não no que a página exibe:",
    steps: [
      {
        title: "1. Consulte o registro DNS TXT do domínio",
        body: "Verifique o registro TXT publicado em _apw.<dominio>, que contém o manifesto APW e a impressão digital k da chave pública (RFC 7638).",
        command: "dig +short TXT _apw.<dominio>",
      },
      {
        title: "2. Inspecione o documento DID público",
        body: "Abra /.well-known/did.json no mesmo domínio e confirme que id corresponde a did:apw:<dominio>, que revoked: true não está definido e que a chave pública corresponde ao valor k do DNS.",
      },
      {
        title: "3. Verifique revogação ou falhas",
        body: "Se o documento declarar revoked: true, ou se o DNS falhar ou a chave não coincidir, trate a identidade como não verificada ou revogada.",
      },
    ],
    statesHeading: "Como interpretar os estados do aviso",
    statesIntro:
      "O aviso opcional nunca fabrica uma verificação. Exibe apenas um destes estados:",
    states: [
      {
        state: "verified",
        tag: "Verificada em data",
        heading: "Identidade do domínio verificada em {date}",
        body: "Na data exibida, o registro DNS _apw e a chave em did.json coincidiram e não estavam revogados.",
      },
      {
        state: "published",
        tag: "Apenas declarada",
        heading: "Este site publica uma identidade",
        body: "O arquivo /.well-known/did.json existe, mas a resolução DNS _apw não foi verificada ou não pôde ser confirmada neste build. É uma declaração do site, não uma verificação.",
      },
      {
        state: "revoked",
        tag: "Revogada",
        heading: "Identidade revogada",
        body: "O documento DID declara revoked: true. Nenhuma marca positiva de confiança é exibida.",
      },
    ],
    staticDateHeading: "Por que builds estáticos mostram uma data",
    staticDateBody:
      "Em sites estáticos, a verificação DNS ocorre durante o build. Como registros DNS e chaves podem mudar ou ser revogados depois, a data informa quando foi a última checagem.",
    technicalHeading: "Referência técnica (opcional)",
    technicalBody:
      "Se quiser inspecionar diretamente o documento técnico em JSON publicado por este site, abra o link secundário abaixo:",
    didDocumentLabel: "Ver documento DID técnico (/.well-known/did.json)",
    backHomeLabel: "Voltar ao início",
  },
};

export function getVerifyIdentityCopy(lang?: string): VerifyIdentityCopy {
  const raw = (lang ?? "").trim().toLowerCase();
  if (raw.startsWith("es")) return COPY.es;
  if (raw.startsWith("zh")) return COPY.zh;
  if (raw.startsWith("pt")) return COPY.pt;
  return COPY.en;
}

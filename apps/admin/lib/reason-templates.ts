// Ready-made reasons for verification decisions, in French and English. The text goes to the
// applicant by SMS and in the app, in the applicant's language; the verifier can edit it first.
export type ReasonTemplate = { id: string; decisions: ("reject" | "request_changes" | "suspend")[]; label: string; fr: string; en: string };

export const REASON_TEMPLATES: ReasonTemplate[] = [
  { id: "blurry", decisions: ["request_changes", "reject"], label: "Photo floue ou illisible", fr: "Une photo de document est floue ou illisible. Reprenez-la en pleine lumière.", en: "A document photo is blurry or unreadable. Please retake it in good light." },
  { id: "missing", decisions: ["request_changes"], label: "Document manquant", fr: "Un document obligatoire manque (CNI, permis ou carte grise).", en: "A required document is missing (ID card, licence or registration)." },
  { id: "expired", decisions: ["request_changes", "reject", "suspend"], label: "Document expiré", fr: "Un de vos documents est expiré. Envoyez un document en cours de validité.", en: "One of your documents has expired. Please send a valid document." },
  { id: "name", decisions: ["request_changes", "reject"], label: "Nom différent de la CNI", fr: "Le nom déclaré ne correspond pas à celui de la CNI.", en: "The name you entered does not match your ID card." },
  { id: "plate", decisions: ["request_changes", "reject"], label: "Plaque différente de la carte grise", fr: "L'immatriculation déclarée ne correspond pas à la carte grise.", en: "The plate you entered does not match the registration document." },
  { id: "selfie", decisions: ["request_changes"], label: "Photo de profil à refaire", fr: "Votre photo de profil doit montrer clairement votre visage, sans lunettes de soleil.", en: "Your profile photo must clearly show your face, without sunglasses." },
  { id: "duplicate", decisions: ["reject", "suspend"], label: "Compte en double", fr: "Ces informations sont déjà utilisées par un autre compte.", en: "These details are already used by another account." },
  { id: "fraud", decisions: ["reject", "suspend"], label: "Document falsifié", fr: "Un document ne semble pas authentique. Contactez le support si c'est une erreur.", en: "A document does not appear to be genuine. Contact support if this is a mistake." },
  { id: "complaints", decisions: ["suspend"], label: "Plaintes de clients", fr: "Votre compte est suspendu après plusieurs plaintes de clients, le temps de l'examen.", en: "Your account is suspended after several customer complaints while we review them." },
];

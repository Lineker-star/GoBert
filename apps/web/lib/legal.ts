// Privacy policy and terms of use, in French and English.
//
// DRAFTS. They describe what the app really does (see docs/GO_LIVE.md, docs/RLS.md and the
// migrations) but have NOT been reviewed by a lawyer. A lawyer practising in Cameroon must check
// them, fill in the parts marked [À compléter] / [To be completed] and confirm the applicable law
// before they can be treated as final. Do not add certifications or guarantees here.
import { SUPPORT_EMAIL, type Locale } from "./site";

export type LegalSection = { title: string; paragraphs?: string[]; items?: string[] };
export type LegalDoc = { title: string; description: string; updated: string; intro: string[]; sections: LegalSection[] };
export type LegalKind = "privacy" | "terms";

/** Shown at the top of both documents, in both languages whatever the page language. */
export const DRAFT_BANNER = {
  fr: {
    title: "Projet — en attente de relecture juridique",
    body: "Ce texte est un projet. Il doit être relu et validé par un avocat au Cameroun avant de devenir définitif.",
  },
  en: {
    title: "Draft — awaiting legal review",
    body: "This text is a draft. It must be reviewed and approved by a lawyer in Cameroon before it becomes final.",
  },
} as const;

export const LEGAL_LABELS = {
  fr: { privacy: "Confidentialité", terms: "Conditions d'utilisation", contact: "Contact", otherDoc: { privacy: "Lire les conditions d'utilisation", terms: "Lire la politique de confidentialité" }, updated: "Dernière mise à jour", legal: "Informations légales" },
  en: { privacy: "Privacy", terms: "Terms of use", contact: "Contact", otherDoc: { privacy: "Read the terms of use", terms: "Read the privacy policy" }, updated: "Last updated", legal: "Legal" },
} as const;

const UPDATED = { fr: "29 décembre 2026 (projet)", en: "29 December 2026 (draft)" };

const PRIVACY: Record<Locale, LegalDoc> = {
  fr: {
    title: "Politique de confidentialité",
    description: "Quelles données GoBert collecte, pourquoi, avec qui elles sont partagées et comment exercer vos droits.",
    updated: UPDATED.fr,
    intro: [
      "GoBert est une application qui met en relation, dans les villes du Cameroun, des clients avec des prestataires vérifiés : riders (moto, taxi, tricycle, camion), loueurs de véhicules, services de livraison, de logistique, de voyage et de déménagement.",
      "Cette politique explique quelles données personnelles nous traitons lorsque vous utilisez gobert.online ou l'application Android, et comment vous pouvez exercer vos droits.",
      "Responsable du traitement : [À compléter : raison sociale, forme juridique, adresse, numéro RCCM de l'exploitant de GoBert].",
    ],
    sections: [
      {
        title: "1. Les données que nous collectons",
        items: [
          "Compte : numéro de téléphone (il sert à vous connecter avec un code reçu par SMS), nom, ville, type de compte (client, rider ou entreprise) et, si vous la donnez, une adresse e-mail.",
          "Visiteurs sans compte : une session invitée anonyme est créée pour réserver ; avant l'envoi d'une demande, un numéro de téléphone joignable peut vous être demandé.",
          "Prestataires : pièces d'identité et documents professionnels (permis, carte grise, assurance, registre de commerce, carte de contribuable selon le cas), informations sur le véhicule (marque, modèle, plaque, année), photo de profil ou logo et photos du véhicule ou du service.",
          "Localisation : la position de votre appareil pendant que vous utilisez l'application, si vous l'autorisez, pour proposer le point de départ, trouver votre ville et les riders proches. Les riders en ligne partagent leur position pour recevoir des courses.",
          "Activité : courses, locations, colis, adresses de départ et d'arrivée, prix affichés, avis et notes, notifications.",
          "Notifications push : si vous les activez, l'abonnement technique de votre navigateur ou téléphone.",
          "Questions posées à l'assistant de l'application.",
          "Données techniques : journaux de connexion et d'erreurs nécessaires au fonctionnement et à la sécurité du service.",
        ],
      },
      {
        title: "2. Pourquoi nous les utilisons",
        items: [
          "Créer et sécuriser votre compte, et vous connecter par SMS.",
          "Calculer un prix, envoyer votre demande aux prestataires proches et suivre la course, la location ou le colis.",
          "Vérifier les prestataires avant de les montrer au public.",
          "Afficher les avis, prévenir la fraude, les abus et les envois automatisés (robots).",
          "Vous envoyer les notifications liées à vos réservations.",
          "Répondre à vos demandes d'assistance.",
          "[À compléter par l'avocat : base légale de chaque traitement (consentement, exécution du service, obligation légale, intérêt légitime).]",
        ],
      },
      {
        title: "3. Ce que les autres utilisateurs voient",
        items: [
          "Le profil public d'un prestataire approuvé : nom, ville, services, véhicule, photos et avis.",
          "Le public voit la position des riders arrondie à environ 100 mètres ; seul le client d'une course en cours voit la position exacte de son rider.",
          "Les pièces d'identité et documents des prestataires restent privés : seuls le prestataire et les administrateurs de GoBert peuvent les consulter.",
          "Les photos sont redessinées sur le téléphone avant l'envoi, ce qui retire la position GPS cachée dans l'image.",
          "Le numéro de téléphone n'est pas montré aux visiteurs de l'annuaire.",
        ],
      },
      {
        title: "4. Prestataires techniques",
        paragraphs: ["Nous faisons appel aux services suivants, qui traitent certaines données pour notre compte ou pour faire fonctionner l'application :"],
        items: [
          "Supabase : hébergement de la base de données, des comptes et des fichiers.",
          "Vercel : hébergement du site web.",
          "Une passerelle SMS installée sur un téléphone Android : envoi des codes de connexion (elle reçoit le numéro et le code).",
          "Cloudflare Turnstile : protection contre les robots lors de la connexion et de l'inscription.",
          "Services OpenStreetMap (fonds de carte, Nominatim, Photon, OSRM) : affichage de la carte, recherche d'adresses et calcul d'itinéraires. Les lieux recherchés et les coordonnées des trajets leur sont envoyés.",
          "Services de notifications push de Google, Mozilla, Apple et Microsoft : acheminement des notifications. Les messages sont chiffrés et ne contiennent ni nom, ni numéro, ni adresse.",
          "[À compléter : pays où ces prestataires hébergent les données et garanties applicables aux transferts hors du Cameroun.]",
        ],
      },
      {
        title: "5. Paiements",
        paragraphs: [
          "GoBert ne traite aucun paiement. Vous payez le prestataire directement (espèces, MTN Mobile Money ou Orange Money, selon ce qu'il accepte). Nous ne recevons ni vos coordonnées bancaires ni vos codes de mobile money.",
        ],
      },
      {
        title: "6. Données enregistrées sur votre appareil",
        paragraphs: [
          "L'application garde sur votre appareil (stockage du navigateur) votre session, la ville choisie et une copie de certaines listes et pages pour fonctionner avec une connexion faible. Nous n'utilisons pas de cookies publicitaires.",
        ],
      },
      {
        title: "7. Durée de conservation",
        paragraphs: [
          "[À compléter : durée de conservation des comptes, des documents des prestataires, de l'historique des courses, des positions et des journaux, et durée après la fermeture d'un compte.]",
          "Un avis peut être modifié pendant 30 jours après la prestation.",
        ],
      },
      {
        title: "8. Vos droits",
        paragraphs: [
          `Vous pouvez demander l'accès à vos données, leur correction ou leur suppression, et retirer votre consentement (par exemple désactiver la localisation ou les notifications dans les réglages de votre appareil). Écrivez à ${SUPPORT_EMAIL} depuis une adresse que nous pouvons relier à votre compte, ou indiquez le numéro de téléphone du compte.`,
          "La suppression du compte se fait aujourd'hui sur demande auprès du support. Certaines données peuvent devoir être conservées plus longtemps lorsque la loi l'exige.",
          "[À compléter par l'avocat : délai de réponse, autorité de contrôle compétente et modalités de réclamation.]",
        ],
      },
      {
        title: "9. Sécurité",
        paragraphs: [
          "Les échanges avec l'application sont chiffrés (HTTPS). L'accès aux données est limité par des règles dans la base de données, et les documents des prestataires sont dans un espace de stockage privé. Aucun système n'est parfaitement sûr : prévenez-nous à l'adresse ci-dessous si vous constatez un problème.",
        ],
      },
      {
        title: "10. Loi applicable",
        paragraphs: [
          "Le traitement de vos données est soumis au droit camerounais, notamment à la législation sur la protection des données à caractère personnel. [À confirmer par l'avocat : texte applicable, obligations de déclaration ou d'autorisation et autorité compétente.]",
        ],
      },
      {
        title: "11. Modifications et contact",
        paragraphs: [
          "Nous publierons ici toute nouvelle version de cette politique, avec sa date.",
          `Pour toute question : ${SUPPORT_EMAIL}.`,
        ],
      },
    ],
  },
  en: {
    title: "Privacy policy",
    description: "What data GoBert collects, why, who it is shared with and how to exercise your rights.",
    updated: UPDATED.en,
    intro: [
      "GoBert is an app that connects customers in towns across Cameroon with verified providers: riders (motorbike, taxi, tricycle, truck), vehicle rental companies, and delivery, logistics, travel and moving services.",
      "This policy explains which personal data we process when you use gobert.online or the Android app, and how you can exercise your rights.",
      "Data controller: [To be completed: company name, legal form, address and RCCM number of the operator of GoBert].",
    ],
    sections: [
      {
        title: "1. The data we collect",
        items: [
          "Account: phone number (used to sign you in with a code sent by SMS), name, town, account type (customer, rider or business) and, if you give one, an email address.",
          "Visitors without an account: an anonymous guest session is created so you can book; before a request is sent you may be asked for a reachable phone number.",
          "Providers: identity and professional documents (driving licence, vehicle registration, insurance, business registration, tax card, depending on the case), vehicle details (make, model, plate, year), profile photo or logo and photos of the vehicle or service.",
          "Location: your device's position while you use the app, if you allow it, to suggest the pickup point and find your town and nearby riders. Riders who are online share their position to receive trips.",
          "Activity: trips, rentals, parcels, pickup and drop-off addresses, prices shown, reviews and ratings, notifications.",
          "Push notifications: if you turn them on, the technical subscription of your browser or phone.",
          "Questions you ask the in-app assistant.",
          "Technical data: connection and error logs needed to run and secure the service.",
        ],
      },
      {
        title: "2. Why we use it",
        items: [
          "To create and secure your account and sign you in by SMS.",
          "To work out a price, send your request to nearby providers and follow the trip, rental or parcel.",
          "To check providers before showing them to the public.",
          "To show reviews and prevent fraud, abuse and automated (bot) traffic.",
          "To send you notifications about your bookings.",
          "To answer your support requests.",
          "[To be completed by the lawyer: legal basis of each processing (consent, performance of the service, legal obligation, legitimate interest).]",
        ],
      },
      {
        title: "3. What other users see",
        items: [
          "An approved provider's public profile: name, town, services, vehicle, photos and reviews.",
          "The public sees riders' positions rounded to about 100 metres; only the customer of a trip in progress sees their rider's exact position.",
          "Providers' identity documents stay private: only the provider and GoBert administrators can see them.",
          "Photos are redrawn on the phone before upload, which removes the GPS position hidden in the image.",
          "Phone numbers are not shown to visitors of the directory.",
        ],
      },
      {
        title: "4. Service providers",
        paragraphs: ["We use the following services, which process some data on our behalf or to make the app work:"],
        items: [
          "Supabase: hosting of the database, accounts and files.",
          "Vercel: hosting of the website.",
          "An SMS gateway running on an Android phone: sends sign-in codes (it receives the phone number and the code).",
          "Cloudflare Turnstile: protection against bots at sign-in and sign-up.",
          "OpenStreetMap services (map tiles, Nominatim, Photon, OSRM): map display, address search and route calculation. The places you search for and trip coordinates are sent to them.",
          "Push notification services of Google, Mozilla, Apple and Microsoft: deliver notifications. Messages are encrypted and contain no names, phone numbers or addresses.",
          "[To be completed: countries where these providers store data and the safeguards for transfers outside Cameroon.]",
        ],
      },
      {
        title: "5. Payments",
        paragraphs: [
          "GoBert does not process any payment. You pay the provider directly (cash, MTN Mobile Money or Orange Money, depending on what they accept). We never receive your bank details or mobile money codes.",
        ],
      },
      {
        title: "6. Data stored on your device",
        paragraphs: [
          "The app keeps your session, the town you chose and a copy of some lists and pages on your device (browser storage) so it works on a weak connection. We do not use advertising cookies.",
        ],
      },
      {
        title: "7. How long we keep data",
        paragraphs: [
          "[To be completed: how long accounts, provider documents, trip history, positions and logs are kept, and for how long after an account is closed.]",
          "A review can be edited for 30 days after the service.",
        ],
      },
      {
        title: "8. Your rights",
        paragraphs: [
          `You can ask to access, correct or delete your data, and withdraw your consent (for example by turning off location or notifications in your device settings). Write to ${SUPPORT_EMAIL} from an address we can link to your account, or give the account's phone number.`,
          "Today an account is deleted on request to support. Some data may have to be kept longer where the law requires it.",
          "[To be completed by the lawyer: response time, competent supervisory authority and how to lodge a complaint.]",
        ],
      },
      {
        title: "9. Security",
        paragraphs: [
          "Traffic with the app is encrypted (HTTPS). Access to data is limited by rules in the database, and providers' documents are kept in private storage. No system is perfectly secure: tell us at the address below if you notice a problem.",
        ],
      },
      {
        title: "10. Applicable law",
        paragraphs: [
          "The processing of your data is governed by the law of Cameroon, in particular its legislation on the protection of personal data. [To be confirmed by the lawyer: applicable text, any declaration or authorisation duties and the competent authority.]",
        ],
      },
      {
        title: "11. Changes and contact",
        paragraphs: ["We will publish any new version of this policy here, with its date.", `Questions: ${SUPPORT_EMAIL}.`],
      },
    ],
  },
};

const TERMS: Record<Locale, LegalDoc> = {
  fr: {
    title: "Conditions d'utilisation",
    description: "Les règles d'utilisation de GoBert pour les clients, les riders et les entreprises.",
    updated: UPDATED.fr,
    intro: [
      "Ces conditions s'appliquent à l'utilisation du site gobert.online et de l'application GoBert. En créant un compte ou en réservant, vous les acceptez.",
      "Exploitant : [À compléter : raison sociale, forme juridique, adresse, numéro RCCM].",
    ],
    sections: [
      {
        title: "1. Le service",
        paragraphs: [
          "GoBert est une plateforme de mise en relation. Elle permet de trouver et de contacter des prestataires indépendants (riders, loueurs de véhicules, services de livraison, de logistique, de voyage et de déménagement) et de leur envoyer une demande.",
          "La course, la location ou la livraison est réalisée par le prestataire. [À confirmer par l'avocat : statut de GoBert et répartition des responsabilités entre GoBert, le prestataire et le client.]",
        ],
      },
      {
        title: "2. Compte",
        items: [
          "Vous vous connectez avec votre numéro de téléphone et un code reçu par SMS. Vous êtes responsable de l'usage de votre compte et devez donner des informations exactes.",
          "Vous pouvez réserver comme invité ; un numéro de téléphone joignable peut être demandé avant l'envoi d'une demande.",
          "[À compléter : âge minimum pour créer un compte.]",
        ],
      },
      {
        title: "3. Prestataires",
        items: [
          "Les riders et entreprises fournissent les documents demandés (identité, permis, carte grise, assurance, registre de commerce selon le cas). Un administrateur les vérifie avant de rendre le profil public.",
          "Le prestataire s'engage à disposer des autorisations, permis et assurances exigés pour son activité et à garder ses informations à jour.",
          "GoBert peut demander des corrections, refuser, masquer ou suspendre un profil, notamment en cas de documents inexacts, de plaintes ou d'abus.",
        ],
      },
      {
        title: "4. Prix et paiement",
        items: [
          "Le prix est affiché dans l'application avant que vous confirmiez la demande.",
          "GoBert ne prend aucun paiement : vous payez le prestataire directement, en espèces ou par mobile money (MTN Mobile Money, Orange Money) selon ce qu'il accepte.",
          "[À compléter : règles en cas de changement de trajet, d'attente, d'annulation et de litige sur le prix.]",
        ],
      },
      {
        title: "5. Réservations, colis et locations",
        items: [
          "Une demande est envoyée aux prestataires proches ; elle n'est confirmée que lorsqu'un prestataire l'accepte.",
          "Pour un colis, l'expéditeur garantit que le contenu est licite et correctement décrit. [À compléter : liste des objets interdits.]",
          "Pour une location, les conditions du loueur (caution, durée, état du véhicule) s'appliquent en plus des présentes.",
          "Pour éviter les abus, le nombre de demandes par heure est limité.",
        ],
      },
      {
        title: "6. Comportement et avis",
        items: [
          "Respectez les autres utilisateurs, le code de la route et la loi. Toute fraude, menace ou fausse réservation peut entraîner la suspension du compte.",
          "Les avis doivent être sincères et porter sur une prestation réelle ; on ne peut pas noter son propre service. Un avis peut être modifié pendant 30 jours.",
        ],
      },
      {
        title: "7. Disponibilité et responsabilité",
        paragraphs: [
          "Nous faisons de notre mieux pour que l'application fonctionne, mais elle peut être interrompue (réseau, maintenance, services de cartes). L'arrivée d'un prestataire n'est pas garantie.",
          "[À compléter par l'avocat : limites de responsabilité de GoBert, conformes au droit camerounais.]",
        ],
      },
      {
        title: "8. Données personnelles",
        paragraphs: ["Le traitement de vos données est décrit dans la politique de confidentialité."],
      },
      {
        title: "9. Modifications, droit applicable et contact",
        paragraphs: [
          "Nous publierons ici toute nouvelle version de ces conditions, avec sa date.",
          "Ces conditions sont soumises au droit camerounais. [À confirmer par l'avocat : tribunal compétent et procédure de réclamation.]",
          `Contact : ${SUPPORT_EMAIL}.`,
        ],
      },
    ],
  },
  en: {
    title: "Terms of use",
    description: "The rules for using GoBert as a customer, a rider or a business.",
    updated: UPDATED.en,
    intro: [
      "These terms apply to the use of gobert.online and the GoBert app. By creating an account or booking, you accept them.",
      "Operator: [To be completed: company name, legal form, address, RCCM number].",
    ],
    sections: [
      {
        title: "1. The service",
        paragraphs: [
          "GoBert is a platform that connects people. It lets you find and contact independent providers (riders, vehicle rental companies, delivery, logistics, travel and moving services) and send them a request.",
          "The trip, rental or delivery is carried out by the provider. [To be confirmed by the lawyer: GoBert's status and how responsibility is shared between GoBert, the provider and the customer.]",
        ],
      },
      {
        title: "2. Account",
        items: [
          "You sign in with your phone number and a code sent by SMS. You are responsible for the use of your account and must give accurate information.",
          "You can book as a guest; a reachable phone number may be required before a request is sent.",
          "[To be completed: minimum age to create an account.]",
        ],
      },
      {
        title: "3. Providers",
        items: [
          "Riders and businesses provide the requested documents (identity, driving licence, vehicle registration, insurance, business registration depending on the case). An administrator checks them before the profile is made public.",
          "Providers undertake to hold the authorisations, licences and insurance required for their activity and to keep their information up to date.",
          "GoBert may ask for corrections, refuse, hide or suspend a profile, in particular for inaccurate documents, complaints or abuse.",
        ],
      },
      {
        title: "4. Prices and payment",
        items: [
          "The price is shown in the app before you confirm the request.",
          "GoBert takes no payment: you pay the provider directly, in cash or by mobile money (MTN Mobile Money, Orange Money) depending on what they accept.",
          "[To be completed: rules for route changes, waiting, cancellations and price disputes.]",
        ],
      },
      {
        title: "5. Bookings, parcels and rentals",
        items: [
          "A request is sent to nearby providers; it is only confirmed when a provider accepts it.",
          "For a parcel, the sender guarantees that the contents are lawful and correctly described. [To be completed: list of prohibited items.]",
          "For a rental, the rental company's own conditions (deposit, duration, condition of the vehicle) apply in addition to these terms.",
          "To prevent abuse, the number of requests per hour is limited.",
        ],
      },
      {
        title: "6. Behaviour and reviews",
        items: [
          "Respect other users, the highway code and the law. Fraud, threats or fake bookings may lead to suspension of the account.",
          "Reviews must be honest and about a real service; you cannot rate your own service. A review can be edited for 30 days.",
        ],
      },
      {
        title: "7. Availability and liability",
        paragraphs: [
          "We do our best to keep the app running, but it may be interrupted (network, maintenance, map services). A provider's arrival is not guaranteed.",
          "[To be completed by the lawyer: limits of GoBert's liability, in line with the law of Cameroon.]",
        ],
      },
      {
        title: "8. Personal data",
        paragraphs: ["How we process your data is described in the privacy policy."],
      },
      {
        title: "9. Changes, applicable law and contact",
        paragraphs: [
          "We will publish any new version of these terms here, with its date.",
          "These terms are governed by the law of Cameroon. [To be confirmed by the lawyer: competent court and complaints procedure.]",
          `Contact: ${SUPPORT_EMAIL}.`,
        ],
      },
    ],
  },
};

export function legalDoc(kind: LegalKind, locale: Locale): LegalDoc {
  return (kind === "privacy" ? PRIVACY : TERMS)[locale];
}

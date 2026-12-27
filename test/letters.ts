import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { FIXTURE_DIR } from '../src/fixture-eval';
import type { Example } from '../src/learn';
/** Invented everyday letters that have nothing to do with each other, except the usual phrases. Whatever folders they lie in, none may pull another one along. */
export const GERMAN = [
  'Fahrradwerkstatt Kettenblatt\nGuten Tag, Ihr Fahrrad ist fertig repariert. Wir haben die Kette getauscht, das Licht eingestellt und beide Reifen aufgepumpt. Bitte holen Sie es bis Freitag bei uns ab, wir haben von neun bis achtzehn Uhr offen. Bei Fragen rufen Sie uns bitte an. Vielen Dank und freundliche Grüße',
  'Zahnarztpraxis am Stadtpark\nSehr geehrte Patientin, sehr geehrter Patient, wir möchten Sie an die jährliche Kontrolle erinnern. Bitte rufen Sie uns an, damit wir einen Termin für Sie finden. Die Praxis ist im August für zwei Wochen geschlossen. Bei Fragen sind wir gerne für Sie da. Mit freundlichen Grüßen',
  'Umzüge Packesel\nGuten Tag, vielen Dank für Ihre Anfrage zum Umzug. Wir kommen gerne vorbei und sehen uns die Wohnung an. Für Kartons und Möbel brauchen wir einen Wagen und drei Leute, das dauert einen Tag. Bitte geben Sie uns bis nächste Woche Bescheid. Mit freundlichen Grüßen',
  'Kindergarten Sonnenblume\nLiebe Eltern, am Montag machen wir einen Ausflug in den Wald. Bitte geben Sie Ihrem Kind feste Schuhe, eine Jacke und eine Jause mit. Wir gehen um neun Uhr los und sind zu Mittag wieder da. Vielen Dank für Ihre Hilfe und liebe Grüße vom ganzen Team',
  'Bücherei Lindenplatz\nGuten Tag, die Leihfrist für drei Romane ist abgelaufen. Bitte bringen Sie die Bände in den nächsten Tagen zurück oder verlängern Sie online. Nach vier Wochen verrechnen wir eine kleine Gebühr. Unsere Öffnungszeiten finden Sie an der Tür. Mit freundlichen Grüßen',
  'Schwimmverein Delphin\nLiebe Mitglieder, das Hallenbad wird im Herbst saniert. Wir trainieren deshalb bis Dezember im Freibad, bitte bringt warme Sachen mit. Neue Zeiten für Kinder und Erwachsene hängen im Vereinslokal. Bei Fragen meldet euch bitte beim Vorstand. Vielen Dank und liebe Grüße',
  'Tischlerei Hobelspan\nSehr geehrte Damen und Herren, der Kasten aus Eichenholz ist fertig geölt. Wir liefern ihn am Donnerstag und bauen ihn bei Ihnen auf. Bitte sorgen Sie dafür, dass wir vor dem Haus halten können. Wenn der Tag nicht passt, rufen Sie uns bitte an. Mit freundlichen Grüßen',
  'Tierheim Pfotenglück\nGuten Tag, danke für Ihr Interesse an der Katze Minka. Sie ist geimpft, sehr ruhig und mag keine Hunde. Kommen Sie bitte am Wochenende vorbei, damit Sie einander kennenlernen. Wir haben am Samstag und Sonntag von zehn bis sechzehn Uhr offen. Liebe Grüße',
];
export const ENGLISH = [
  'Bramble Lane Workshop\nHello, thank you for signing up for our pottery workshop. We will start at ten in the morning and have lunch together. Please bring an apron and a towel, everything else is provided. If you cannot come, please let us know so that we can offer your place to someone else. Kind regards',
  'Harbour View Lettings\nDear tenant, the windows in your flat will be replaced next month. The fitters will need access to every room for one day. Please move your furniture away from the walls before they arrive. If you have any questions, please contact our office. Thank you for your patience. Yours sincerely',
  'Greenfield Allotments\nDear member, the water supply will be switched off for the winter at the end of this month. Please empty your barrels and close all taps. The gate code will change in January and we will send you the new one by post. Thank you for keeping the paths clear. Best wishes',
  'Puffin Travel Club\nHello everyone, we are planning a walking holiday in Scotland this spring. There will be five days of easy hikes, and we will stay in small guest houses. Please tell us by Friday if you would like to join and whether you need a single room. We look forward to hearing from you. Best wishes',
  'Oakridge Veterinary Surgery\nDear owner, our records show that your dog is due for a booster vaccination. Please call us to make an appointment that suits you. We are open every weekday and on Saturday mornings. If you have moved or no longer have your pet, please let us know. Kind regards',
  'Melody House\nDear parents, piano lessons will start again after the summer break. Your child will need the second exercise book, which you can order from us. Please make sure they practise for a few minutes every day. If you want to change the time, please send us a message. Thank you and see you soon',
  'Riverside Community Kitchen\nHello, thank you for offering to help. We cook for about sixty people every Wednesday and are always short of hands for chopping and washing up. Please wear closed shoes and tie back long hair. If you have an allergy, please tell the cook before you start. We look forward to meeting you. Best wishes',
  'Northgate Cinema Society\nDear member, the autumn programme is ready and you will find it with this letter. We are showing twelve silent films with live music. Please book your seats early, because the hall is small. If you would like to help at the door, let us know. Thank you for your support. Yours sincerely',
];
export const ITALIAN = [
  'Scuola di Cucina Rosmarino\nGentile signora, il corso di pasta fresca comincia giovedì alle diciotto. Portate un grembiule e un contenitore per la cena, perché alla fine potete portare a casa tutto quello che avete preparato. Se non potete venire, per favore chiamateci prima di mercoledì. Grazie mille e cordiali saluti',
  'Condominio Via dei Tigli\nGentili condomini, la prossima settimana gli operai puliranno le scale e ripareranno il cancello del garage. Vi preghiamo di spostare le biciclette e di non lasciare niente davanti alle porte. Per qualsiasi domanda potete chiamare l’amministratore dopo le quindici. Grazie per la collaborazione e cordiali saluti',
];
/** Invented frames around a text: what mails, invitations, companies and forms add to every document. Two texts in the same frame still have nothing to do with each other. */
export const FRAMES: Record<string, (body: string, i: number) => string> = {
  teams: b =>
    `${b}\n________________\nMicrosoft Teams-Besprechung\nNehmen Sie auf Ihrem Computer oder in der mobilen App teil\nHier klicken, um an der Besprechung teilzunehmen\nBesprechungs-ID: 312 445 901 22\nKennung: aB3dEf\nTeams herunterladen | Im Web beitreten\nOder per Telefon einwählen (nur Audio)\nWeitere Informationen | Besprechungsoptionen`,
  zoom: b =>
    `${b}\nYou are invited to a scheduled Zoom meeting.\nJoin Zoom Meeting\nhttps://zoom.example/j/9912345\nMeeting ID: 991 2345 001\nPasscode: 440912\nOne tap mobile\nDial by your location\nFind your local number\nPlease download and import the calendar file to your system`,
  disclaimer_de: b =>
    `${b}\nDiese Nachricht enthält vertrauliche und rechtlich geschützte Informationen und ist nur für den angegebenen Empfänger bestimmt. Wenn Sie nicht der richtige Adressat sind oder diese E-Mail irrtümlich erhalten haben, informieren Sie bitte sofort den Absender und vernichten Sie diese Nachricht. Das unerlaubte Kopieren sowie die unbefugte Weitergabe dieser E-Mail und der darin enthaltenen Informationen ist nicht gestattet. Bitte denken Sie an die Umwelt, bevor Sie diese Nachricht ausdrucken.`,
  disclaimer_en: b =>
    `${b}\nThis email and any attachments are confidential and intended solely for the use of the individual to whom it is addressed. If you are not the intended recipient, you must not copy, distribute or take any action in reliance on it. If you have received this email in error, please notify the sender immediately and delete it from your system. The sender accepts no liability for any damage caused by any virus transmitted by this email.`,
  footer_at: (b, i) =>
    `${b}\nFirma ${['Adler', 'Birke', 'Citrus', 'Dorn', 'Efeu', 'Falke', 'Ginster', 'Hafer'][i % 8]} GmbH | Musterstraße ${i + 1} | 1010 Wien | Österreich\nTelefon +43 1 000 00 ${i} | Fax +43 1 000 00 9${i} | E-Mail office@beispiel.example | www.beispiel.example\nFirmenbuchnummer FN 12345${i}a | Handelsgericht Wien | UID ATU1234567${i}\nBankverbindung: Musterbank AG | IBAN AT00 0000 0000 0000 000${i} | BIC MUSTATWW\nGeschäftsführung: Mag. Muster | Sitz der Gesellschaft: Wien`,
  own_letter: b =>
    `Kim Beispiel\nLindengasse 12/7\n0000 Musterstadt\nkim.beispiel@post.example\n0660 000 00 00\n\nMusterstadt, am 3. Mai 2026\n\n${b}\n\nKim Beispiel\nLindengasse 12/7, 0000 Musterstadt`,
  form: b =>
    `Antragsformular\nBitte in Blockbuchstaben ausfüllen und Zutreffendes ankreuzen\nFamilienname: ________ Vorname: ________\nGeburtsdatum: ________ Staatsbürgerschaft: ________\nAnschrift (Straße, Hausnummer, Postleitzahl, Ort): ________\nTelefonnummer: ________ E-Mail: ________\n${b}\nIch bestätige die Richtigkeit und Vollständigkeit meiner Angaben.\nOrt, Datum: ________ Unterschrift: ________`,
};
/** The first two sentences, without the salutation: a short mail. */
export const short = (letter: string) =>
  letter
    .split('\n')[1]!
    .split(/(?<=[.!?])\s+/)
    .slice(0, 2)
    .join(' ');

export const letter = (i: number) =>
  [
    // unrelated everyday letters
    'Guten Tag, Ihr Fahrrad ist fertig repariert. Wir haben die Kette getauscht, das Licht eingestellt und beide Reifen aufgepumpt. Bitte holen Sie es bis Freitag bei uns ab, wir haben von neun bis achtzehn Uhr offen.',
    'Guten Tag, wir möchten Sie an die Kontrolle beim Zahnarzt erinnern. Bitte rufen Sie uns an, damit wir einen Termin für Sie finden. Die Praxis ist im August für zwei Wochen geschlossen.',
    'Guten Tag, vielen Dank für Ihre Anfrage zum Umzug. Wir kommen gerne vorbei und sehen uns die Wohnung an. Für Kartons und Möbel brauchen wir einen Wagen und drei Leute, das dauert einen Tag.',
  ][i]!;
/** Invented: folder, names, texts. Two are filed by a person, the third arrives later. */
export const FAMILIES: [string, string[], string[]][] = [
  [
    'personal',
    ['Chorbrief 1.txt', 'Chorbrief 2.txt', 'Chorbrief 3.txt'],
    [
      'Chorgemeinschaft Musterstadt\nLiebe Sängerinnen und Sänger, die nächste Probe ist am Dienstag im Pfarrsaal. Bitte bringt die Noten für den Sommerabend mit. Tenor und Bass proben eine halbe Stunde früher. Euer Chorleiter',
      'Chorgemeinschaft Musterstadt\nLiebe Sängerinnen und Sänger, im Juni entfallen zwei Proben im Pfarrsaal. Die Noten für das Herbstkonzert liegen auf. Alt und Sopran proben getrennt. Euer Chorleiter',
      'Chorgemeinschaft Musterstadt\nLiebe Sängerinnen und Sänger, wir suchen Verstärkung im Tenor. Die Probe am Dienstag im Pfarrsaal beginnt später, neue Noten werden verteilt. Euer Chorleiter',
    ],
  ],
  [
    'uni',
    ['reading a.txt', 'reading b.txt', 'reading c.txt'],
    [
      'Reading group notes. Speaker presented pollen grains and sediment layers. Discussion: dating of grains, sampling the sediment layer, open question about contamination. Next speaker picks the paper.',
      'Reading group notes. Speaker presented charcoal particles for the sediment layer. Discussion: contamination, burnt wood, dating. Next speaker picks the paper.',
      'Reading group notes. Speaker presented fossil grains. Discussion: dating shows grains outlast forests, sediment layer sampling, contamination again. Next speaker picks the paper.',
    ],
  ],
  [
    'admin',
    ['Aushang alt.txt', 'Aushang neu.txt', 'Hausbrief.txt'],
    [
      'Hausverwaltung Beispielhof\nSehr geehrte Bewohner, die Müllräume werden am Mittwoch gereinigt. Bitte stellen Sie keine Fahrräder im Stiegenhaus ab. Der Hausbesorger ist vormittags erreichbar.',
      'Hausverwaltung Beispielhof\nSehr geehrte Bewohner, der Aufzug wird am Donnerstag überprüft. Bitte benützen Sie das Stiegenhaus. Der Hausbesorger ist vormittags erreichbar.',
      'Hausverwaltung Beispielhof\nSehr geehrte Bewohner, im Stiegenhaus wird das Licht erneuert. Bitte räumen Sie Fahrräder weg. Der Hausbesorger ist nachmittags erreichbar.',
    ],
  ],
];
export const [CHOR, READING] = FAMILIES as [(typeof FAMILIES)[0], (typeof FAMILIES)[0]];
/** The test documents and the route each one belongs to, without those that go to review. */
export const LABELS: [string, string][] = Object.entries(
  JSON.parse(await readFile(join(FIXTURE_DIR, 'labels.json'), 'utf8')) as Record<string, string>,
).filter(([, l]) => l !== 'review');
/** Sorted files of which only the names are known. */
export const named = (route: string, ...names: string[]): Example[] =>
  names.map(name => ({ route, name, features: new Map() }));

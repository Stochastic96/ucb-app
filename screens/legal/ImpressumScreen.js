import React from 'react';
import { View, Text, StyleSheet, ScrollView } from 'react-native';
import { useThemedStyles } from '../../theme/ThemeProvider';

function Section({ title, children }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.card}>{children}</View>
    </View>
  );
}

function Row({ label, value }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

export default function ImpressumScreen() {
  const styles = useThemedStyles(makeStyles);
  return (
    <ScrollView style={styles.container} contentContainerStyle={{ paddingBottom: 40 }}>
      <View style={styles.disclaimerBanner}>
        <Text style={styles.disclaimerText}>
          Diese App ist eine unabhängige Studierenden-App und keine offizielle App der Hochschule Trier oder des Umwelt-Campus Birkenfeld.
        </Text>
      </View>

      <Section title="App-Information">
        <Row label="Name" value="UCB – Campus-Begleiter" />
        <Row label="Version" value="2.0.0" />
        <Row label="Art" value="Unabhängige, inoffizielle Studierenden-App" />
        <Row label="Plattform" value="iOS / Android (React Native)" />
      </Section>

      <Section title="Diensteanbieter / App-Betreiber (§ 5 DDG)">
        <Row label="Diensteanbieter" value="Prashant Sharma" />
        <Row label="Postanschrift" value={"c/o Umwelt-Campus Birkenfeld\nCampusallee 9–11, Geb. 9924\n55768 Birkenfeld, Deutschland"} />
        <Row label="E-Mail" value="ucb-app-dev@umwelt-campus.de" />
        <Row label="Rechtsform" value="Privatperson, nicht-kommerziell" />
      </Section>

      <Section title="Über diese App">
        <Text style={styles.body}>
          Diese App wurde von einem Studenten des Umwelt-Campus Birkenfeld in Eigeninitiative entwickelt, um internationalen Studierenden den Campus-Alltag zu erleichtern. Sie ist eine unabhängige, inoffizielle und kostenlose Studierenden-App, ohne Auftrag, Unterstützung oder Haftung der Hochschule Trier.{'\n\n'}Sie enthält keinerlei Analyse-, Tracking- oder Werbe-Code und funktioniert so weit wie möglich offline (siehe Datenschutz).
        </Text>
      </Section>

      <Section title="Hochschule / Infrastruktur-Anbieter">
        <Text style={styles.body}>
          Die Hochschule Trier ist nicht Betreiberin dieser App. Die App nutzt die Stud.IP-Schnittstelle der Hochschule, bei der sich Studierende mit ihrem eigenen Zugang anmelden.
        </Text>
        <Text style={[styles.body, { marginTop: 8 }]}>Hochschule Trier — Umwelt-Campus Birkenfeld</Text>
        <Text style={styles.body}>Campusallee 9–11</Text>
        <Text style={styles.body}>55768 Birkenfeld</Text>
        <Text style={styles.body}>Deutschland</Text>
        <Text style={[styles.body, { marginTop: 8 }]}>Web: www.umwelt-campus.de</Text>
      </Section>

      <Section title="Technische Grundlage">
        <Text style={styles.body}>
          Diese App nutzt die offizielle Stud.IP JSON API v1 der Hochschule Trier zur Authentifizierung und zum Abruf von Kursdaten, Terminen und Neuigkeiten.
        </Text>
        <Text style={[styles.body, { marginTop: 8 }]}>
          Stud.IP: studip.hochschule-trier.de
        </Text>
      </Section>

      <Section title="KI-Hinweis">
        <Text style={styles.body}>
          Teile dieser App wurden mit Unterstützung von KI-Entwicklungstools (GitHub Copilot, Claude von Anthropic) erstellt. Die KI-Nutzung bezieht sich ausschließlich auf die Entwicklungsphase. Die App selbst enthält keine KI-Funktionen zur Laufzeit.
        </Text>
      </Section>

      <Section title="Haftungsausschluss">
        <Text style={styles.body}>
          Diese App wird ohne Gewähr bereitgestellt. Alle angezeigten Daten stammen direkt aus Stud.IP. Die Hochschule Trier ist für den Inhalt dieser App nicht verantwortlich. Für die Richtigkeit, Vollständigkeit und Aktualität der Daten übernimmt der Entwickler keine Haftung.
        </Text>
      </Section>
    </ScrollView>
  );
}

const makeStyles = (c) => StyleSheet.create({
  container: { flex: 1, backgroundColor: c.bg },
  disclaimerBanner: {
    margin: 16,
    backgroundColor: c.warningSurface,
    borderColor: c.warningBorder,
    borderWidth: 1,
    borderRadius: 10,
    padding: 14,
  },
  disclaimerText: { ...c.type.bodySm, color: c.onWarning },
  section: { marginHorizontal: 16, marginTop: 20 },
  sectionTitle: {
    ...c.type.micro,
    color: c.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.8,
    marginBottom: 8,
  },
  card: {
    backgroundColor: c.surface,
    borderRadius: c.radius.md,
    padding: 14,
    ...c.shadows.card,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: c.border,
  },
  label: { ...c.type.bodySm, fontSize: 14, color: c.textMuted },
  value: { ...c.type.bodySm, fontSize: 14, fontFamily: c.fonts.bodyMedium, color: c.text, textAlign: 'right', flex: 1, marginLeft: 12 },
  body: { ...c.type.bodySm, fontSize: 14, color: c.textSecondary, lineHeight: 21 },
});

// scripts/extract-database-schema.ts
import fs from 'fs';
import path from 'path';
import * as prettier from 'prettier';

// Read the database.types.ts file from shared-types package
const databaseTypesPath = path.join(process.cwd(), 'packages/shared-types/src/database.types.ts');
const content = fs.readFileSync(databaseTypesPath, 'utf-8');

// Extract the Tables section - handle both old and new format
let tablesMatch = content.match(/public:\s*{\s*Tables:\s*{([\s\S]*?)}\s*Views:/);
if (!tablesMatch) {
	// Try old format
	tablesMatch = content.match(/Tables:\s*{([\s\S]*?)}\s*;\s*Views:/);
}
if (!tablesMatch) {
	console.error('Could not find Tables section in database.types.ts');
	console.error('Tried both: "public: { Tables: {" and "Tables: {" patterns');
	process.exit(1);
}

const tablesContent = tablesMatch[1];

let lightweightSchema = `export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[];\n\n`;
lightweightSchema += `export type DatabaseSchema = {\n`;

const tables: string[] = [];

// Split tables by looking for pattern: "tablename: {"
// This handles multi-line Row definitions better
const tableSections = tablesContent.split(/\n\s{6}(?=\w+:\s*{)/);

for (const section of tableSections) {
	if (!section.trim()) continue;

	// New CLI output places ComputedFields before Insert. Both delimit the end of Row.
	const tableMatch = section.match(
		/^(\w+):\s*{\s*Row:\s*{([\s\S]*?)}\s*;?\s*(?:ComputedFields|Insert):/
	);
	if (!tableMatch) throw new Error('Unexpected public table definition in database.types.ts');

	const tableName = tableMatch[1];
	const rowContent = tableMatch[2]
		.split('\n')
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map((line) => {
			// Replace Database["public"]["Enums"][...] with string
			const cleanedLine = line.replace(
				/Database\["public"\]\["Enums"\]\["[^"]+"\]/g,
				'string'
			);
			return `        ${cleanedLine}`;
		})
		.join('\n');

	tables.push(`    ${tableName}: {\n${rowContent}\n    }`);
}

if (tables.length === 0) throw new Error('No public tables found in database.types.ts');
lightweightSchema += tables.join(';\n') + ';\n';
lightweightSchema += `};\n\n`;
lightweightSchema += `export const tableNames = [\n`;
lightweightSchema += tables
	.map((table) => {
		const name = table.trim().split(':')[0].trim();
		return `    '${name}'`;
	})
	.join(',\n');
lightweightSchema += `\n] as const;\n`;

// Write the lightweight schema to shared-types only
const sharedTypesOutputPath = path.join(
	process.cwd(),
	'packages/shared-types/src/database.schema.ts'
);

async function writeSchema() {
	const body = await prettier.format(lightweightSchema, {
		...(await prettier.resolveConfig(sharedTypesOutputPath)),
		filepath: sharedTypesOutputPath
	});
	const existing = fs.existsSync(sharedTypesOutputPath)
		? fs.readFileSync(sharedTypesOutputPath, 'utf8')
		: '';
	const label = '// packages/shared-types/src/database.schema.ts';
	const stamp = existing.match(/^\/\/ Generated on: (.+)$/m)?.[1];
	const render = (date: string) => `${label}\n// Generated on: ${date}\n\n${body}`;
	if (stamp && existing === render(stamp)) {
		console.log(`Lightweight schema is current (${tables.length} public tables).`);
		return;
	}
	fs.writeFileSync(sharedTypesOutputPath, render(new Date().toISOString()));
	console.log(`Updated ${sharedTypesOutputPath} (${tables.length} public tables).`);
}

void writeSchema();

import fs from 'node:fs';
import path from 'node:path';
import JSZip from 'jszip';
import ignore from 'ignore';

const projectRoot = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(projectRoot, 'package.json'), 'utf8'));
const outputName = `${packageJson.name}-v${packageJson.version.replace(/\./g, '')}.eext`;

// Read .edaignore rules
const edaignorePath = path.join(projectRoot, '.edaignore');
const edaignoreContent = fs.readFileSync(edaignorePath, 'utf8');
const ig = ignore().add(edaignoreContent);

// Collect all files in the project (excluding node_modules)
function collectFiles(dir: string, base: string = ''): string[] {
	const entries = fs.readdirSync(dir, { withFileTypes: true });
	const files: string[] = [];
	for (const entry of entries) {
		const fullPath = path.join(dir, entry.name);
		const relPath = base ? `${base}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			// Skip node_modules and .git
			if (entry.name === 'node_modules' || entry.name === '.git') continue;
			files.push(...collectFiles(fullPath, relPath));
		} else {
			files.push(relPath);
		}
	}
	return files;
}

(async () => {
	const allFiles = collectFiles(projectRoot);

	// Filter using .edaignore
	const includedFiles = allFiles.filter(f => !ig.ignores(f));

	console.log(`Packaging ${includedFiles.length} files into ${outputName}...`);

	// Create ZIP
	const zip = new JSZip();

	for (const file of includedFiles) {
		const filePath = path.join(projectRoot, file);
		const content = fs.readFileSync(filePath);
		zip.file(file, content);
	}

	// Generate .eext (ZIP format)
	const buffer = await zip.generateAsync({
		type: 'nodebuffer',
		compression: 'DEFLATE',
		compressionOptions: { level: 9 },
	});

	const outputPath = path.join(projectRoot, outputName);
	fs.writeFileSync(outputPath, buffer);

	const sizeKB = (buffer.length / 1024).toFixed(1);
	console.log(`Created ${outputName} (${sizeKB} KB)`);
	console.log(`Output: ${outputPath}`);
})();

import { expect, test } from "bun:test";
import { OpenverseImagesProvider } from "./openverse-images.ts";
import { WikimediaCommonsProvider } from "./wikimedia-commons.ts";

// #1258/#1259, 54eeeb621. Both visual sources adopted the license table's credit requirement at this merge.
test("visual search retains unnamed public-domain works and only named BY or BY-SA works", async () => {
	for (const version of ["1.0", "2.0", "2.5", "3.0", "4.0"]) {
		const licenses = [
			{
				code: "by",
				version,
				id: `CC-BY-${version}`,
				credit: "required",
				path: `licenses/by/${version}`,
			},
			{
				code: "by-sa",
				version,
				id: `CC-BY-SA-${version}`,
				credit: "required",
				path: `licenses/by-sa/${version}`,
			},
			{
				code: "cc0",
				version: "1.0",
				id: "CC0-1.0",
				credit: "optional",
				path: "publicdomain/zero/1.0",
			},
			{
				code: "pdm",
				version: "1.0",
				id: "LicenseRef-PDM-1.0",
				credit: "optional",
				path: "publicdomain/mark/1.0",
			},
		] as const;
		const records = licenses.flatMap((license) =>
			[undefined, "", "  ", "River Lee", "이하늘"].map((author, i) => ({
				license,
				author,
				title: `${license.code} ${i}`,
			})),
		);
		const expected = records.flatMap(({ license, author, title }) => {
			const name = author?.trim();
			return license.credit === "required" && !name
				? []
				: [
						{
							title,
							author: name || "unknown",
							id: license.id,
							credit: license.credit,
						},
					];
		});
		const openverse = {
			results: records.map(({ license, author, title }, i) => ({
				id: `11111111-1111-4111-8111-${String(i + 1).padStart(12, "0")}`,
				source: "stocksnap",
				title,
				creator: author,
				license: license.code,
				license_version: license.version,
				foreign_landing_url: `https://stocksnap.io/photo/${i}`,
				url: `https://cdn.stocksnap.io/${i}.jpg`,
			})),
		};
		const commons = {
			query: {
				pages: records.map(({ license, author, title }, i) => ({
					pageid: i + 1,
					index: i + 1,
					title: `File:${title}`,
					imageinfo: [
						{
							mime: "image/jpeg",
							url: `https://upload.wikimedia.org/${i}.jpg`,
							thumburl: `https://upload.wikimedia.org/${i}-small.jpg`,
							descriptionurl: `https://commons.wikimedia.org/wiki/File:${i}.jpg`,
							extmetadata: {
								LicenseUrl: {
									value: `https://creativecommons.org/${license.path}/`,
								},
								Artist: { value: author },
								ObjectName: { value: title },
							},
						},
					],
				})),
			},
		};
		const stub = (response: object) => ({
			env: {},
			keys: () => undefined,
			fetch: Object.assign(async () => Response.json(response), {
				preconnect: () => {},
			}),
		});
		for (const provider of [
			new OpenverseImagesProvider(stub(openverse)),
			new WikimediaCommonsProvider(stub(commons)),
		]) {
			const page = await provider.search(
				{
					query: "landscape",
					kind: "photo",
					orientation: "any",
					licenses: ["by", "by-sa", "cc0", "pd"],
					page: 1,
				},
				{},
			);
			expect(page.dropped, `${provider.id}/${version}`).toBe(
				records.length - expected.length,
			);
			expect(
				page.items.map(({ title, author, license }) => ({
					title,
					author,
					id: license.id,
					credit: license.credit,
				})),
				`${provider.id}/${version}`,
			).toEqual(expected);
		}
	}
});

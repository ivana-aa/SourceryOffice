// Keep mixed-script word expansion readable and identical in paint and caret geometry.
function limitCjkWordExpansion(spacing,runs){
 if(!Number.isFinite(spacing)||spacing<=0||!runs.some(run=>/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(run.text??'')))return spacing;
 const size=Math.max(1,...runs.map(run=>Number.isFinite(run.fontSize)?run.fontSize:16));
 return Math.min(spacing,size*.75);
}
const paintBefore='const spacingPerSpace = calculateJustifySpacing({\n\t\tlineWidth: line.naturalWidth ?? line.width,\n\t\tavailableWidth,\n\t\tspaceCount,\n\t\tshouldJustify: justifyShouldApply\n\t});';
const caretBefore='extraPerSpace: calculateJustifySpacing({\n\t\t\tlineWidth: line.naturalWidth ?? line.width,\n\t\t\tavailableWidth,\n\t\t\tspaceCount: totalSpaces,\n\t\t\tshouldJustify: true\n\t\t}),';
const paintMarker='/* OfficeLab: cap mixed-script word expansion in paint. */',caretMarker='/* OfficeLab: use identical mixed-script expansion in caret mapping. */';
module.exports={limitCjkWordExpansion,patches:[{before:paintBefore,marker:paintMarker,after:paintMarker+'\n'+paintBefore.replace('= calculateJustifySpacing','= ('+limitCjkWordExpansion.toString()+')(calculateJustifySpacing').replace('\n\t});','\n\t}),runsForLine);')},{before:caretBefore,marker:caretMarker,after:caretMarker+'\n'+caretBefore.replace(': calculateJustifySpacing',': ('+limitCjkWordExpansion.toString()+')(calculateJustifySpacing').replace('\n\t\t}),','\n\t\t}),sliceRunsForLine(block,line)),')}]};

for(const patch of module.exports.patches){patch.beforeCjs=patch.before.replace('calculateJustifySpacing','require_SuperConverter.calculateJustifySpacing');patch.afterCjs=patch.after.replace('calculateJustifySpacing','require_SuperConverter.calculateJustifySpacing');}

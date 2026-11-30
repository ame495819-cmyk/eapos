'use strict';

async function resetWithExternalBackup({ options, db, createExternalBackup, timeoutMs = 15000 }) {
  if (!options || options.confirm !== 'تصفير') throw new Error('كلمة التأكيد غير صحيحة');
  if (!['transactions', 'all'].includes(options.scope)) throw new Error('نطاق التصفير غير معروف');

  let snapshot;
  try { snapshot = db.loadState(); }
  catch (error) { throw new Error(`تعذر تجهيز نسخة ما قبل التصفير: ${error.message}`); }
  if (!snapshot) throw new Error('تعذر قراءة البيانات لإنشاء نسخة ما قبل التصفير');

  let timeout;
  const pending = createExternalBackup(snapshot)
    .then(() => 'done')
    .catch(error => {
      console.warn('External pre-reset backup failed:', error.message);
      return 'failed';
    });
  const timedOut = new Promise(resolve => {
    timeout = setTimeout(() => resolve('pending'), timeoutMs);
  });
  const externalBackup = await Promise.race([pending, timedOut]);
  clearTimeout(timeout);
  if (externalBackup !== 'done') {
    throw new Error(externalBackup === 'pending'
      ? 'لم يكتمل حفظ النسخة الاحتياطية الخارجية خلال المهلة. لم يتم تصفير أي بيانات؛ تحقق من القرص وحاول مرة أخرى.'
      : 'فشل حفظ النسخة الاحتياطية الخارجية. لم يتم تصفير أي بيانات؛ تحقق من القرص وحاول مرة أخرى.');
  }

  const result = db.resetData(options);
  result.externalBackup = externalBackup;
  return result;
}

module.exports = { resetWithExternalBackup };

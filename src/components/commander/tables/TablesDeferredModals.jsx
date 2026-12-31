import AddTableModal from './AddTableModal';
import BatchProvisionTablesModal from './BatchProvisionTablesModal';
import BulkTimeCreditModal from './BulkTimeCreditModal';

export default function TablesDeferredModals({
  showAddModal,
  addProps,
  showBatchProvisionModal,
  batchProps,
  showBulkCreditModal,
  bulkCreditProps,
}) {
  return (
    <>
      {showAddModal && <AddTableModal {...addProps} />}
      {showBatchProvisionModal && <BatchProvisionTablesModal {...batchProps} />}
      {showBulkCreditModal && <BulkTimeCreditModal {...bulkCreditProps} />}
    </>
  );
}

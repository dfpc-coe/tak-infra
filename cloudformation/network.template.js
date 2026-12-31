import cf from '@openaddresses/cloudfriend';
import S3 from './lib/network-s3.js';
import DB from './lib/network-db.js';
import Alarms from './lib/network-alarms.js';
import KMS from './lib/network-kms.js';
import ELB from './lib/network-elb.js';
import LetsEncrypt from './lib/network-letsencrypt.js';
import {
   RDS as RDSAlarms
} from '@openaddresses/batch-alarms';

export default cf.merge(
    DB, KMS, Alarms, ELB, S3, LetsEncrypt,
    {
        Description: 'Template for @tak-ps/tak-infra',
        Parameters: {
            GitSha: {
                Description: 'GitSha that is currently being deployed',
                Type: 'String'
            },
            Environment: {
                Description: 'VPC/ECS Stack to deploy into',
                Type: 'String',
                Default: 'prod'
            },
            HighAvailability: {
                Description: 'High Availability Mode',
                Default: 'false',
                Type: 'String',
                AllowedValues: ['true', 'false']
            }
        },
        Conditions: {
            CreateProdResources: cf.equals(cf.ref('HighAvailability'), 'true')
        },
        Resources: {
            TaskCpu: {
                Type: 'AWS::SSM::Parameter',
                Properties: {
                    Name: cf.join(['/', cf.stackName, '/task-cpu']),
                    Description: 'CPU units of the TAK Server task, read by the service stack',
                    Type: 'String',
                    Value: cf.if('CreateProdResources', String(1024 * 8), String(1024 * 4))
                }
            },
            TaskMemory: {
                Type: 'AWS::SSM::Parameter',
                Properties: {
                    Name: cf.join(['/', cf.stackName, '/task-memory']),
                    Description: 'Memory (MiB) of the TAK Server task, read by the service stack',
                    Type: 'String',
                    Value: cf.if('CreateProdResources', String(4096 * 8), String(4096 * 4))
                }
            },
            ApplicationAssociation: {
                Type: 'AWS::ServiceCatalogAppRegistry::ResourceAssociation',
                Properties: {
                    Application: cf.join(['arn:', cf.partition, ':servicecatalog:', cf.region, ':', cf.accountId, ':/applications/', cf.importValue(cf.join(['tak-vpc-', cf.ref('Environment'), '-application']))]),
                    Resource: cf.stackId,
                    ResourceType: 'CFN_STACK'
                }
            }
        }
    },
    RDSAlarms({
       prefix: 'Batch',
       topic: cf.ref('AlarmTopic'),
       cluster: cf.ref('DBCluster')
    })
);
